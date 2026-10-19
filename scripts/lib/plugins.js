// Source plugins (docs/plugins.md): find them, read their records, check the records, and turn them into daily
// timeline lines and source-dump conversations. Identifiers and former names are masked here, for every plugin.

const fs = require('fs');
const path = require('path');
const { DATA, RAW, KIT } = require('./paths');
const config = require('./config');
const { maskPII } = require('./pii');
const { redactDeadnames } = require('../redact-deadname');

const scrub = (s) => redactDeadnames(maskPII(s));

// Canonical names for platform handles, from meta/aliases.json
function aliasNames() {
  const map = new Map();
  try {
    for (const [slug, e] of Object.entries(JSON.parse(fs.readFileSync(path.join(DATA, 'meta', 'aliases.json'), 'utf8')))) {
      for (const a of e.aliases || []) if (a.name) map.set(`${(a.platform || '').toLowerCase()}|${a.name.toLowerCase()}`, { name: e.canonical || slug, slug });
    }
  } catch { /* no aliases yet */ }
  return map;
}

function context() {
  const names = aliasNames();
  return {
    RAW, DATA, config,
    rel: (p) => `_raw/${path.relative(RAW, p).replace(/\\/g, '/')}`,
    aliases: {
      name: (platform, handle) => (names.get(`${String(platform).toLowerCase()}|${String(handle).trim().toLowerCase()}`) || {}).name || null,
      slug: (platform, handle) => (names.get(`${String(platform).toLowerCase()}|${String(handle).trim().toLowerCase()}`) || {}).slug || null,
    },
  };
}

// id -> plugin; the data repo's sources/ overrides the kit's
function findPlugins() {
  const out = new Map();
  for (const dir of [path.join(KIT, 'sources'), path.join(DATA, 'sources')]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
      const p = require(path.join(dir, f));
      if (!p || !p.id || typeof p.read !== 'function') throw new Error(`${path.join(dir, f)}: a plugin needs an id and a read()`);
      out.set(p.id, { dedupe: 'label', dump: false, ...p, file: path.join(dir, f) });
    }
  }
  return out;
}

const dayOf = (r) => r.day || new Date(r.time).toISOString().slice(0, 10);

function check(r, plugin, seen) {
  const where = `${plugin.id} record ${r && r.id}`;
  if (!r || typeof r !== 'object') throw new Error(`${plugin.id}: read() yielded ${r}`);
  if (!r.id) throw new Error(`${plugin.id}: a record has no id`);
  if (seen.has(r.id)) throw new Error(`${where}: id is not unique`);
  seen.add(r.id);
  if (!r.kind) throw new Error(`${where}: no kind`);
  if (!(Number.isFinite(r.time) || /^\d{4}-\d{2}-\d{2}$/.test(r.day || ''))) throw new Error(`${where}: needs a time (UTC ms) or a day (YYYY-MM-DD)`);
  if (!r.ref || !r.ref.file) throw new Error(`${where}: no ref.file`);
  return { source: plugin.id, ...r };
}

function readRecords(plugin, ctx = context()) {
  const seen = new Set();
  return [...plugin.read(ctx)].map((r) => check(r, plugin, seen));
}

const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
const format = (l) => `- ${Number.isFinite(l.time) ? `[${hhmm(l.time)}] ` : ''}**${l.label}**${l.text ? `: ${l.text}` : ''} — *Source: ${l.ref.file}*`;

// day -> [{ line, key }], masked
function render(plugin, records, ctx = context()) {
  const byDay = new Map();
  for (const r of records) (byDay.get(dayOf(r)) || byDay.set(dayOf(r), []).get(dayOf(r))).push(r);
  const out = new Map();
  for (const [day, rs] of [...byDay].sort()) {
    const lines = plugin.lines ? plugin.lines(rs, ctx) : rs.map((r) => ({ label: r.thread || r.kind, text: r.text, ref: r.ref }));
    out.set(day, lines.map((l) => {
      const line = scrub(format(l));
      return { line, key: plugin.dedupe === 'line' ? line.replace(/ — \*Source:.*$/, '') : `**${scrub(l.label)}**` };
    }));
  }
  return out;
}

// Adds each line whose key isn't in its day file yet, above any ## Notes. -> { added, present, created, files }
function write(byDay, { dry = false } = {}) {
  const DAILY = path.join(DATA, 'timeline', 'daily');
  let added = 0, present = 0, created = 0, files = 0;
  const fresh = [];
  for (const [day, lines] of byDay) {
    const file = path.join(DAILY, `${day}.md`);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const seen = new Set();
    const todo = lines.filter((l) => {
      if ((existing && existing.includes(l.key)) || seen.has(l.key)) { present++; return false; }
      seen.add(l.key);
      return true;
    }).map((l) => l.line);
    if (!todo.length) continue;
    added += todo.length; files++;
    fresh.push(...todo.map((l) => `${day} ${l}`));
    if (dry) continue;
    if (!existing) { fs.mkdirSync(DAILY, { recursive: true }); fs.writeFileSync(file, `# ${day}\n\n## Events\n${todo.join('\n')}\n`); created++; continue; }
    const at = existing.search(/\n## Notes\b/);
    fs.writeFileSync(file, at < 0 ? `${existing.trimEnd()}\n${todo.join('\n')}\n`
      : `${existing.slice(0, at).trimEnd()}\n${todo.join('\n')}\n${existing.slice(at)}`);
  }
  return { added, present, created, files, fresh };
}

// source-dump.js: the records of `dump: 'thread'` plugins in a time range, as conversations
function dumpThreads(inRange, want = () => true) {
  const ctx = context();
  const threads = [];
  for (const p of findPlugins().values()) {
    if (p.dump !== 'thread' || !want(p.id) || (p.detect && !p.detect(ctx))) continue;
    const byThread = new Map();
    for (const r of readRecords(p, ctx)) {
      const ms = Number.isFinite(r.time) ? r.time : Date.parse(`${r.day}T12:00:00Z`);
      if (!inRange(ms)) continue;
      const t = r.thread || p.name || p.id;
      (byThread.get(t) || byThread.set(t, []).get(t)).push({ ms, author: r.author || '?', text: r.text || '' });
    }
    for (const [title, msgs] of byThread) threads.push({ title, msgs });
  }
  return threads;
}

module.exports = { findPlugins, context, readRecords, render, write, dumpThreads, dayOf, scrub };
