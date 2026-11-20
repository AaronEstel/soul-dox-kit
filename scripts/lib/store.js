// The archive's structured store: one SQLite file, .souldox-index/archive.db, holding
//   records   every source plugin's records (docs/plugins.md), for readers: source-dump.js, the media list, stats.js
//   cites     every "*Source: …*" in the day files, by day and by source: what rollup-status.js and upkeep.js count
//   lines     the day files' event lines (label, time, text), for questions about the timeline itself
// Everything in it is derived: records from the exports in _raw/, cites and lines from timeline/daily/. Nothing is
// edited here by hand and it is never committed; delete the file and the next command builds it again.
//
// Records are read from the export again when anything they came from has changed:
//   - the plugin's file and the files it requires (the code that made them),
//   - soul-dox.config.js, and the names it got from meta/aliases.json: the lookups it made through ctx.aliases
//     are kept with their answers, so an alias added for someone else changes nothing; a plugin whose code reads
//     aliases.json itself is re-read whenever that file changes,
//   - every file the records cite, the two folders above each (a new thread or a new export file changes a
//     folder's date), and the plugin's own folder with what's directly in it.
// A change deeper than that which no record cites isn't seen: `source-dump.js --fresh` re-reads everything.
// A stored record has no `data` (that is for the plugin's own lines()).
//
// Uses node:sqlite, which is part of Node from 22.13 on; no package to install.

const fs = require('fs');
const path = require('path');
const { DATA, RAW, INDEX, KIT, CONFIG_FILE } = require('./paths');
const { sourceKey } = require('./rollup-rules');

const SCHEMA = 6;
const FILE = path.join(INDEX, 'archive.db');
const MANY = 20000;   // more cited files than this: watch their folders instead of each file
const DAY = 864e5;

let db = null;
function open() {
  if (db) return db;
  // Node still calls its SQLite module experimental and says so on every run
  const warn = process.emitWarning;
  process.emitWarning = (w, ...rest) => (/SQLite/.test(String((w && w.message) || w)) ? undefined : warn.call(process, w, ...rest));
  let sqlite;
  try { sqlite = require('node:sqlite'); } catch (e) { throw new Error(`the archive's store needs Node 22.13 or later (this is ${process.versions.node}): ${e.message}`); } finally { process.emitWarning = warn; }
  fs.mkdirSync(INDEX, { recursive: true });
  const connect = () => {
    const d = new sqlite.DatabaseSync(FILE);
    // WAL: several readers (agents in worktrees, the index build's parallel dumps) while one writes. Nothing here
    // can't be made again, so writes don't wait for the disk.
    d.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA busy_timeout = 120000; PRAGMA cache_size = -131072; PRAGMA temp_store = MEMORY;');
    d.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
    return d;
  };
  db = connect();
  const version = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get();
  if (version && Number(version.value) !== SCHEMA) {
    // an older layout: start the file over rather than carry its space along
    db.close();
    for (const ext of ['', '-wal', '-shm']) { try { fs.rmSync(FILE + ext, { force: true }); } catch { /* in use by another run: its tables are replaced below */ } }
    db = connect();
  }
  // (if the old file couldn't be removed, its tables are dropped here instead)
  const now = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get();
  if (!now || Number(now.value) !== SCHEMA) {
    db.exec(`
      DROP TABLE IF EXISTS records; DROP TABLE IF EXISTS plugins; DROP TABLE IF EXISTS days; DROP TABLE IF EXISTS cites; DROP TABLE IF EXISTS lines;
      CREATE TABLE records (
        plugin TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
        ms INTEGER NOT NULL,          -- UTC milliseconds (noon of its day, for a record with only a day)
        day TEXT NOT NULL,            -- the day it is filed under: the owner's local day at the time
        thread TEXT, author TEXT, text TEXT,
        file TEXT, locator TEXT,      -- where it came from (ref.file, ref.locator)
        shadowed INTEGER NOT NULL DEFAULT 0, detail INTEGER NOT NULL DEFAULT 0,
        rest TEXT NOT NULL,           -- the record's other fields as JSON (attachments, links, people, …)
        PRIMARY KEY (plugin, id));
      CREATE INDEX records_time ON records (plugin, ms);
      -- who said how much in which conversation and when, answered from the index alone (stats.js)
      CREATE INDEX records_talk ON records (day, thread, author, plugin, kind, shadowed);
      CREATE TABLE plugins (plugin TEXT PRIMARY KEY, code TEXT NOT NULL, files TEXT NOT NULL, aliases TEXT NOT NULL, count INTEGER NOT NULL, built TEXT NOT NULL);
      CREATE TABLE days (day TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL);
      CREATE TABLE cites (day TEXT NOT NULL, source TEXT NOT NULL, cite TEXT NOT NULL);
      CREATE INDEX cites_day ON cites (day);
      CREATE INDEX cites_source ON cites (source, day);
      CREATE TABLE lines (day TEXT NOT NULL, n INTEGER NOT NULL, time TEXT, label TEXT, text TEXT NOT NULL, source TEXT, PRIMARY KEY (day, n));
      CREATE INDEX lines_label ON lines (label, day);
      INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', '${SCHEMA}');`);
  }
  // the month files the first record cache kept, before the store
  try { fs.rmSync(path.join(INDEX, 'records'), { recursive: true, force: true }); } catch { /* in use: next time */ }
  return db;
}
function transaction(fn) {
  const d = open();
  d.exec('BEGIN IMMEDIATE');
  try { const r = fn(d); d.exec('COMMIT'); return r; } catch (e) { try { d.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; }
}

// ---------------------------------------------------------------------------------------------- records
const stat = (p) => { try { const s = fs.statSync(p); return `${s.isDirectory() ? 'd' : s.size}:${Math.round(s.mtimeMs)}`; } catch { return '-'; } };
// the day a record is filed under: the owner's local day then (lib/local-time.js), as the day files are
const { localStamp } = require('./local-time');
const dayOf = (r) => r.day || localStamp(r.time).day;
const msOf = (r) => (Number.isFinite(r.time) ? r.time : Date.parse(`${r.day}T12:00:00Z`));

// The code and settings records are made with: the plugin's file and every file of the kit (or the data repo's
// sources/) it loads, and the config. Editing another part of the kit leaves a plugin's records alone.
const ours = (file) => !/[\\/]node_modules[\\/]/.test(file) && (file.startsWith(KIT) || file.startsWith(path.join(DATA, 'sources')));
function loadedBy(file) {
  const seen = new Set();
  (function walk(m) {
    if (!m || seen.has(m.filename) || !ours(m.filename)) return;
    seen.add(m.filename);
    for (const c of m.children || []) walk(c);
  })(require.cache[file]);
  seen.add(file);
  return [...seen].sort();
}
const codeStamps = new Map();
function code(plugin) {
  if (!codeStamps.has(plugin.id)) {
    codeStamps.set(plugin.id, `v${SCHEMA} config=${settings()} ` + loadedBy(plugin.file).map((f) => `${path.basename(f)}=${stat(f)}`).join(' '));
  }
  return codeStamps.get(plugin.id);
}

// The settings records can depend on: the config without the parts applied after a record is read (masking and
// former names are applied to lines and dumps, never stored) or used only by other tools. Changing a masking rule
// doesn't make every export be read again.
const AFTER_RECORDS = ['pii', 'formerNames', 'upkeep', 'rollup', 'orbit', 'captionHost', 'FILE'];
let settingsHash = null;
function settings() {
  if (!settingsHash) {
    const config = require('./config');
    const kept = Object.fromEntries(Object.entries(config).filter(([k]) => !AFTER_RECORDS.includes(k)));
    const text = JSON.stringify(kept, (k, v) => (v instanceof RegExp || typeof v === 'function' ? String(v) : v));
    settingsHash = require('crypto').createHash('sha1').update(text).digest('hex').slice(0, 12);
  }
  return settingsHash;
}

// The files and folders to watch for a plugin: [[path under _raw/, stat]]
function watched(plugin, ctx, records) {
  const paths = new Set();
  const up = (rel, levels) => { for (let d = path.posix.dirname(rel), i = 0; i < levels && d && d !== '.'; d = path.posix.dirname(d), i++) paths.add(d); };
  const cited = new Set();
  for (const r of records) for (const f of [r.ref.file, ...(r.ref.also || [])]) if (typeof f === 'string' && f.startsWith('_raw/')) cited.add(f.slice(5));
  for (const f of cited) { if (cited.size <= MANY) paths.add(f); up(f, 2); }
  const folders = [].concat(typeof plugin.folder === 'function' ? plugin.folder(ctx) : plugin.folder || []).filter(Boolean);
  for (const f of folders) {
    const rel = f.replace(/\\/g, '/').replace(/\/$/, '');
    paths.add(rel);
    try { const inside = fs.readdirSync(path.join(RAW, rel)); if (inside.length <= 2000) for (const n of inside) paths.add(`${rel}/${n}`); } catch { /* not there */ }
  }
  return [...paths].sort().map((p) => [p, stat(path.join(RAW, p))]);
}

// What a plugin's records took from meta/aliases.json. A plugin whose code (or a file it loads) reads the file
// itself depends on all of it: { file: stat }. Otherwise only on the lookups it made: { lookups: { key: answer } }.
const ALIASES = path.join(DATA, 'meta', 'aliases.json');
const readsAliases = new Map();
function ownAliases(plugin) {
  if (!readsAliases.has(plugin.id)) readsAliases.set(plugin.id, loadedBy(plugin.file).some((f) => { try { return f !== __filename && !/[\\/]plugins\.js$/.test(f) && fs.readFileSync(f, 'utf8').includes('aliases.json'); } catch { return false; } }));
  return readsAliases.get(plugin.id);
}
const aliasState = (plugin, log) => (ownAliases(plugin) ? { file: stat(ALIASES) } : { lookups: Object.fromEntries(log || []) });
function aliasesCurrent(plugin, ctx, saved) {
  if (saved.file !== undefined || ownAliases(plugin)) return saved.file === stat(ALIASES);
  for (const [key, was] of Object.entries(saved.lookups || {})) {
    const [platform, handle] = key.split('\u0001');
    const name = ctx.aliases.name(platform, handle);
    if ((name ? `${name}\u0001${ctx.aliases.slug(platform, handle)}` : '') !== was) return false;
  }
  return true;
}

function current(plugin, ctx) {
  const row = open().prepare('SELECT code, files, aliases FROM plugins WHERE plugin = ?').get(plugin.id);
  return Boolean(row) && row.code === code(plugin) && JSON.parse(row.files).every(([p, s]) => stat(path.join(RAW, p)) === s) && aliasesCurrent(plugin, ctx, JSON.parse(row.aliases));
}

function save(plugin, ctx, records, aliasLog) {
  transaction((d) => {
    d.prepare('DELETE FROM records WHERE plugin = ?').run(plugin.id);
    const add = d.prepare('INSERT INTO records (plugin, id, kind, ms, day, thread, author, text, file, locator, shadowed, detail, rest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const r of records) {
      // the columns hold these; `rest` is whatever else the record has (time or day, attachments, links, people, …)
      // eslint-disable-next-line no-unused-vars
      const { data, source, id, kind, thread, author, text, ref, shadowed, detail, ...rest } = r;
      const { file, locator, ...refRest } = ref;
      if (locator !== undefined && typeof locator !== 'string') refRest.locator = locator;
      if (shadowed !== undefined && shadowed !== true) rest.shadowed = shadowed;
      if (detail !== undefined && detail !== true) rest.detail = detail;
      if (Object.keys(refRest).length) rest.ref = refRest;
      if (text !== undefined && typeof text !== 'string') rest.text = text;
      add.run(plugin.id, String(id), String(kind), msOf(r), dayOf(r), thread ?? null, author ?? null, typeof text === 'string' ? text : null,
        file, typeof locator === 'string' ? locator : null, shadowed === true ? 1 : 0, detail === true ? 1 : 0, JSON.stringify(rest));
    }
    d.prepare('INSERT OR REPLACE INTO plugins (plugin, code, files, aliases, count, built) VALUES (?, ?, ?, ?, ?, ?)')
      .run(plugin.id, code(plugin), JSON.stringify(watched(plugin, ctx, records)), JSON.stringify(aliasState(plugin, aliasLog)), records.length, new Date().toISOString());
  });
}

// A stored row back as the record it was (without `data`)
function revive(row) {
  const rest = JSON.parse(row.rest);
  const r = { source: row.plugin, id: row.id, kind: row.kind };
  if (row.thread != null) r.thread = row.thread;
  if (row.author != null) r.author = row.author;
  if (row.text != null) r.text = row.text;
  if (row.shadowed) r.shadowed = true;
  if (row.detail) r.detail = true;
  Object.assign(r, rest);
  r.ref = { file: row.file, ...(row.locator == null ? {} : { locator: row.locator }), ...(rest.ref || {}) };
  return r;
}

// read: () => the plugin's checked records, read from its export. from/to (UTC ms) narrow what comes back (a day
// either side: callers' ranges are in local time); fresh re-reads the export whatever the store holds.
// A store that can't be read or written (a full disk, a lock that never clears) just means reading the export.
function cachedRecords(plugin, ctx, read, { from = -Infinity, to = Infinity, fresh = false } = {}) {
  const lo = Number.isFinite(from) ? from - DAY : -8.64e15, hi = Number.isFinite(to) ? to + DAY : 8.64e15;
  const load = () => open().prepare('SELECT * FROM records WHERE plugin = ? AND ms >= ? AND ms < ? ORDER BY rowid').all(plugin.id, lo, hi).map(revive);
  if (!fresh) {
    try { if (current(plugin, ctx)) return load(); } catch (e) { if (process.env.SOULDOX_DEBUG) console.error(`store (${plugin.id}): ${e.message}`); }
  }
  // the names it asks ctx.aliases for while reading are noted, to know later whether they'd still come out the same
  const aliasLog = (ctx.aliasLog = new Map());
  let records;
  try { records = read(); } finally { delete ctx.aliasLog; }
  try { save(plugin, ctx, records, aliasLog); return load(); } catch (e) { if (process.env.SOULDOX_DEBUG) console.error(`store (${plugin.id}): ${e.message}`); }
  return records.filter((r) => msOf(r) >= lo && msOf(r) < hi);
}

// ---------------------------------------------------------------------------------------------- the day files
const DAILY = path.join(DATA, 'timeline', 'daily');
const LINE = /^- (?:\[(\d{1,2}:\d{2})\] )?(?:\*\*([^*]+)\*\*)?/;

// Brings cites and lines up to date with timeline/daily/: only the day files whose size or date changed are read.
// -> the number of day files read
let synced = false;
function syncDays() {
  if (synced) return 0;
  const d = open();
  const known = new Map(d.prepare('SELECT day, size, mtime FROM days').all().map((r) => [r.day, r]));
  const changed = [], seen = new Set();
  for (const f of fs.existsSync(DAILY) ? fs.readdirSync(DAILY) : []) {
    if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(f)) continue;
    const day = f.slice(0, 10);
    seen.add(day);
    let st;
    try { st = fs.statSync(path.join(DAILY, f)); } catch { continue; }
    const was = known.get(day);
    if (!was || was.size !== st.size || was.mtime !== Math.round(st.mtimeMs)) changed.push({ day, size: st.size, mtime: Math.round(st.mtimeMs) });
  }
  const gone = [...known.keys()].filter((day) => !seen.has(day));
  if (changed.length || gone.length) {
    transaction(() => {
      const clear = ['days', 'cites', 'lines'].map((t) => d.prepare(`DELETE FROM ${t} WHERE day = ?`));
      const addDay = d.prepare('INSERT INTO days (day, size, mtime) VALUES (?, ?, ?)');
      const addCite = d.prepare('INSERT INTO cites (day, source, cite) VALUES (?, ?, ?)');
      const addLine = d.prepare('INSERT INTO lines (day, n, time, label, text, source) VALUES (?, ?, ?, ?, ?, ?)');
      for (const day of gone) for (const c of clear) c.run(day);
      for (const { day, size, mtime } of changed) {
        for (const c of clear) c.run(day);
        let text;
        try { text = fs.readFileSync(path.join(DAILY, `${day}.md`), 'utf8'); } catch { continue; }
        addDay.run(day, size, mtime);
        let n = 0;
        for (const l of text.split(/\r?\n/)) {
          const cites = [...l.matchAll(/\*Source: ([^*]+)\*/g)].map((m) => m[1].trim());
          for (const c of cites) addCite.run(day, sourceKey(c), c);
          if (!l.startsWith('- ')) continue;
          const m = l.match(LINE);
          addLine.run(day, n++, m[1] || null, m[2] || null, l.slice(2).replace(/\s+—\s+\*Source: [^*]*\*\s*$/, ''), cites.length ? sourceKey(cites[0]) : null);
        }
      }
    });
  }
  synced = true;
  return changed.length;
}

// month ('YYYY-MM') -> { days, sources: { key: count } }, for every month with day files
function tallyByMonth() {
  syncDays();
  const d = open(), out = new Map();
  for (const r of d.prepare('SELECT substr(day, 1, 7) AS m, count(*) AS n FROM days GROUP BY m').all()) out.set(r.m, { days: r.n, sources: {} });
  for (const r of d.prepare('SELECT substr(day, 1, 7) AS m, source, count(*) AS n FROM cites GROUP BY m, source').all()) if (out.has(r.m)) out.get(r.m).sources[r.source] = r.n;
  return out;
}
// the files a month's lines from one source cite
function citedFiles(month, source) {
  syncDays();
  return open().prepare('SELECT DISTINCT cite FROM cites WHERE day >= ? AND day <= ? AND source = ?').all(`${month}-01`, `${month}-31`, source).map((r) => r.cite);
}
// source key -> the last day, not after `until`, with a line citing it
function lastDayBySource(until) {
  syncDays();
  return Object.fromEntries(open().prepare('SELECT source, max(day) AS day FROM cites WHERE day <= ? GROUP BY source').all(until).map((r) => [r.source, r.day]));
}

// Read-only questions for stats.js and whatever else wants one: all(sql, ...params) -> rows
function all(sql, ...params) {
  if (!/^\s*(select|with)\b/i.test(sql) || /;\s*\S/.test(sql)) throw new Error('only a single SELECT can be run against the store');
  return open().prepare(sql).all(...params);
}

module.exports = { open, cachedRecords, syncDays, tallyByMonth, citedFiles, lastDayBySource, all, FILE };
