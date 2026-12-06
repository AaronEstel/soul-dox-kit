// The days as they read. A day file (timeline/daily/YYYY-MM-DD.md) holds only what someone wrote or changed: a
// line a rollup gave a summary, a hand-written event, notes. Every other line is generated from the plugins'
// records in the store, and a day is its file with those lines merged in:
//
//   the day file's text (or nothing), then for each plugin in turn (the order run-source.js lists them) its lines
//   for that day that aren't already there, by the rules lib/plugins.js mergeLines() has always applied to a day
//   file: put above ## Notes, under a new "# day / ## Events" when the day had no text, with replaces() swaps made.
//
// So a line with a summary in the file stands for the generated line of the same label, exactly as it used to stop
// a parser from writing that line twice. Readers get days from here (store.days(), store.dayText(day)), never from
// the files alone.
//
// Three things are kept so that isn't worked out afresh each time (lib/store.js has the tables):
//   gen     each plugin's rendered lines, made again from the stored records (no export is read) when the records
//           were re-read or when what renders them changed: the config, masking rules included, the code in
//           lib/plugins.js and what it loads, or a name looked up in meta/aliases.json while rendering
//   days    each day's merged text, made again when its day file's size or date changes, when a plugin's lines for
//           that day changed (gen_days.rev), or when something a present() hook looked at did (another day's
//           file, whether a file is cited anywhere)
//   cites, lines   the index of those merged days
// replaces() and present() are functions and can't be stored: for a day with such a line, the plugin's lines()
// runs again on that day's stored records when the day is merged.

const fs = require('fs');
const path = require('path');
const { DAILY, KIT } = require('./paths');
const config = require('./config');
const store = require('./store');
const P = require('./plugins');
const { sourceKey } = require('./rollup-rules');

let found = null;
const plugins = () => (found ||= P.findPlugins());
let context = null;
const ctxOf = () => (context ||= P.context());

// ------------------------------------------------------------------------------------ generated lines
// What lines are rendered with besides the records: the settings (all of them but the ones no line sees) and the
// code that formats and masks: lib/plugins.js and the kit's scripts it loads (pii, former names, local time, voice
// and captions). A plugin's own code is already part of its records' stamp. The store and this file are left
// out, with whatever only they load: which modules those have loaded by now depends on the script that is running,
// and the stamp must come out the same from every script.
const NOT_IN_LINES = ['upkeep', 'rollup', 'orbit', 'captionHost', 'context', 'FILE'];
let rendering = null;
function renderStamp() {
  if (!rendering) {
    const settings = store.hashOf(Object.fromEntries(Object.entries(config).filter(([k]) => !NOT_IN_LINES.includes(k))));
    const scripts = path.join(KIT, 'scripts') + path.sep, seen = new Set();
    (function walk(m) {
      if (!m || seen.has(m.filename) || !m.filename.startsWith(scripts) || /[\\/]lib[\\/](store|days|paths)\.js$/.test(m.filename)) return;
      seen.add(m.filename);
      for (const c of m.children || []) walk(c);
    })(require.cache[require.resolve('./plugins')]);
    const code = [...seen].sort().map((f) => `${path.basename(f)}=${store.stat(f)}`).join(' ');
    if (process.env.SOULDOX_DEBUG) console.error(`lines are rendered with: ${settings} ${code}`);
    rendering = store.sha(`${settings} ${code}`).slice(0, 16);
  }
  return rendering;
}

// A rendered line as it is stored, and back as mergeLines() takes it
const toRow = (x) => ({ line: x.line, key: x.key, whole: x.whole ? 1 : 0, cites: x.cites || null, also: x.also && x.also.length ? JSON.stringify(x.also) : null, hook: x.replaces ? 1 : 0 });
const fromRow = (r) => ({ line: r.line, key: r.key, ...(r.whole ? { whole: true } : {}), ...(r.cites ? { cites: r.cites } : {}), also: r.also ? JSON.parse(r.also) : [] });

// day -> rendered lines, from records as the store holds them (given, or the plugin's stored ones)
function renderDays(plugin, ctx, records = null) {
  const out = new Map();
  const take = (rs) => { for (const [day, xs] of P.render(plugin, rs, ctx)) if (xs.length) out.set(day, [...(out.get(day) || []), ...xs]); };
  if (records) take(records); else store.eachDay(plugin.id, (day, rs) => take(rs));
  return out;
}

// Makes a plugin's lines again if its records or what renders them changed.
// -> { changed: the days whose lines changed, dropped: how many lines those days no longer have }
function generate(plugin, ctx = ctxOf(), { force = false } = {}) {
  const db = store.open();
  const records = db.prepare('SELECT built FROM plugins WHERE plugin = ?').get(plugin.id);
  if (!records) return { changed: [], dropped: 0 };
  const stamp = `${records.built} ${renderStamp()}`;
  const was = db.prepare('SELECT stamp, aliases FROM gen_plugins WHERE plugin = ?').get(plugin.id);
  if (!force && was && was.stamp === stamp && store.lookupsCurrent(ctx, JSON.parse(was.aliases))) return { changed: [], dropped: 0 };
  // the names lines() asks ctx.aliases for are noted, as they are when records are read
  const log = (ctx.aliasLog = new Map());
  let fresh;
  try { fresh = renderDays(plugin, ctx); } finally { delete ctx.aliasLog; }
  return saveLines(plugin, fresh, stamp, Object.fromEntries(log));
}

// label -> how many of a day's lines have it
function byLabel(rows) {
  const m = new Map();
  for (const r of rows || []) { const k = (r.line.match(/\*\*[^*]+\*\*/) || [r.line])[0]; m.set(k, (m.get(k) || 0) + 1); }
  return m;
}

function saveLines(plugin, fresh, stamp, lookups) {
  const changed = [];
  let dropped = 0;
  store.transaction((db) => {
    const old = new Map();
    for (const r of db.prepare('SELECT day, line, key, whole, cites, also, hook FROM gen WHERE plugin = ? ORDER BY day, n').all(plugin.id)) {
      const { day, ...row } = r;
      (old.get(day) || old.set(day, []).get(day)).push(row);
    }
    const rows = new Map([...fresh].map(([day, xs]) => [day, xs.map(toRow)]));
    for (const day of new Set([...old.keys(), ...rows.keys()])) {
      if (JSON.stringify(old.get(day) || []) === JSON.stringify(rows.get(day) || [])) continue;
      changed.push(day);
      // a label the day has fewer lines under than before: lines went away, rather than changed
      const now = byLabel(rows.get(day));
      for (const [label, n] of byLabel(old.get(day))) dropped += Math.max(0, n - (now.get(label) || 0));
    }
    let n = 0;
    for (const xs of rows.values()) n += xs.length;
    if (changed.length) {
      const rev = Number(store.getMeta('rev') || 0) + 1;
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('rev', ?)").run(String(rev));
      const clear = db.prepare('DELETE FROM gen WHERE plugin = ? AND day = ?');
      const add = db.prepare('INSERT INTO gen (plugin, day, n, line, key, whole, cites, also, hook) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const mark = db.prepare('INSERT OR REPLACE INTO gen_days (plugin, day, rev, n) VALUES (?, ?, ?, ?)');
      for (const day of changed) {
        clear.run(plugin.id, day);
        const xs = rows.get(day) || [];
        xs.forEach((r, i) => add.run(plugin.id, day, i, r.line, r.key, r.whole, r.cites, r.also, r.hook));
        mark.run(plugin.id, day, rev, xs.length);
      }
    }
    db.prepare('INSERT OR REPLACE INTO gen_plugins (plugin, stamp, aliases, lines, built) VALUES (?, ?, ?, ?, ?)').run(plugin.id, stamp, JSON.stringify(lookups), n, new Date().toISOString());
  });
  return { changed: changed.sort(), dropped };
}

// Every plugin's records and lines brought up to date. A plugin whose export isn't in _raw/ keeps what the store
// has for it: its lines stay in the days. One that can't be read says so and keeps what it had. Lines that went
// away are said too: no day file has a copy of them (run-source.js <id> --dry lists what an export gives).
let ensured = false;
function ensure({ again = false } = {}) {
  if (ensured && !again) return;
  if (again) store.recheck();
  const ctx = ctxOf();
  for (const p of plugins().values()) {
    try {
      if (!p.detect || p.detect(ctx)) store.cachedRecords(p, ctx, () => P.readRecords(p, ctx), { from: 0, to: 0 });
      const { dropped } = generate(p, ctx);
      if (dropped) console.error(`${p.name || p.id}: ${dropped} day line${dropped === 1 ? ' is' : 's are'} no longer generated (its export or the settings changed)`);
    } catch (e) { console.error(`${p.name || p.id}: ${e.message} (its lines stay as they were)`); }
  }
  ensured = true;
}

// ------------------------------------------------------------------------------------ merging
const stampOf = (st) => (st ? `${st.size}:${st.mtime}` : '-');
function statDay(day) {
  try { const st = fs.statSync(path.join(DAILY, `${day}.md`)); return { size: st.size, mtime: Math.round(st.mtimeMs) }; } catch { return null; }
}

// The day files, for merging and for present(): what's on disk, or for the days in `over` (day -> text, null for
// no file) that instead. cited(rel): whether any day file cites that file under _raw/ or a folder holding it.
function fileView(over = null) {
  const texts = new Map();
  const text = (day) => {
    if (over && over.has(day)) return over.get(day);
    if (!texts.has(day)) { try { texts.set(day, fs.readFileSync(path.join(DAILY, `${day}.md`), 'utf8')); } catch { texts.set(day, null); } }
    return texts.get(day);
  };
  let cites = null, folders = null;
  const cited = (rel) => {
    if (!cites) {
      // the index of the files' citations (sync() keeps it), with the overridden days' own put in their place
      syncFiles();
      cites = new Map();
      const count = (c, n) => cites.set(c, (cites.get(c) || 0) + n);
      for (const r of store.open().prepare('SELECT day, cite FROM fcites').all()) if (!(over && over.has(r.day))) count(r.cite, 1);
      for (const t of over ? over.values() : []) for (const c of t ? P.citedIn(t) : []) count(c, 1);
      folders = [...cites.keys()].filter((c) => c.endsWith('/'));
    }
    const r = rel.replace(/^_raw\//, '');
    return cites.has(r) || folders.some((c) => r.startsWith(c));
  };
  return { text, cited, over };
}

// A plugin's lines for a day: the stored ones, or where a hook will be asked, lines() run again on the day's
// records. present() is asked about any line not otherwise there. replaces() is only asked about a line of the
// day's text (`text`, as merged so far) that holds the new line's label and isn't that line already; with no such
// line, the stored lines do.
function linesFor(plugin, day, rows, text) {
  let existing = null;
  const asked = (r) => {
    if (!r.hook || !text || !text.includes(r.key)) return false;
    const old = (existing ||= text.split('\n')).find((x) => x.startsWith('- ') && x.includes(r.key));
    return Boolean(old) && old !== r.line;
  };
  if (!plugin.present && !rows.some(asked)) return rows.map(fromRow);
  return P.render(plugin, store.dayRecords(plugin.id, day), ctxOf()).get(day) || [];
}

// One day merged. view: fileView(); override: Map(plugin id -> Map(day -> rendered lines)) to use in place of the
// stored lines (what a fresh read of an export would give, before it is kept).
// -> { text (null: no such day), file (the day file's text), parts: [{ plugin, added, replaced, present }], deps }
let genOfDay = null;
function mergeDay(day, view = fileView(), { override = null } = {}) {
  genOfDay ||= store.open().prepare('SELECT plugin, line, key, whole, cites, also, hook FROM gen WHERE day = ? ORDER BY plugin, n');
  const stored = new Map();
  for (const r of genOfDay.all(day)) (stored.get(r.plugin) || stored.set(r.plugin, []).get(r.plugin)).push(r);
  const file = view.text(day);
  let text = file;
  const parts = [];
  const read = new Set(), asked = {};
  for (const plugin of plugins().values()) {
    const mine = override && override.get(plugin.id);
    if (!mine && !stored.has(plugin.id)) continue;
    const lines = mine ? mine.get(day) || [] : linesFor(plugin, day, stored.get(plugin.id), text);
    if (!lines.length) continue;
    const look = plugin.present ? {
      read: (d) => { read.add(d); return view.text(d) || ''; },
      cited: (rel) => (asked[rel] = view.cited(rel) ? 1 : 0) === 1,
      shift: P.shiftDay,
    } : null;
    const r = P.mergeLines(text, day, lines, { present: plugin.present, look });
    text = r.text;
    parts.push({ plugin: plugin.id, added: r.added, replaced: r.replaced, present: r.present });
  }
  read.delete(day);
  const deps = read.size || Object.keys(asked).length ? { read: [...read].sort(), cited: asked } : null;
  return { text, file, parts, deps };
}

// ------------------------------------------------------------------------------------ the kept days
const LINE = /^- (?:\[(\d{1,2}:\d{2})\] )?(?:\*\*([^*]+)\*\*)?/;
let writers = null;
function writersOf(db) {
  return (writers ||= {
    clear: ['days', 'cites', 'lines'].map((t) => db.prepare(`DELETE FROM d.${t} WHERE day = ?`)),
    day: db.prepare('INSERT INTO d.days (day, size, mtime, text, deps) VALUES (?, ?, ?, ?, ?)'),
    cite: db.prepare('INSERT INTO d.cites (day, source, cite) VALUES (?, ?, ?)'),
    line: db.prepare('INSERT INTO d.lines (day, n, time, label, text, source, origin) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    noFcites: db.prepare('DELETE FROM d.fcites WHERE day = ?'),
    fcite: db.prepare('INSERT INTO d.fcites (day, cite) VALUES (?, ?)'),
  });
}

// Keeps one merged day: its text, citations and event lines
function keep(db, day, st, m, view) {
  const w = writersOf(db);
  for (const c of w.clear) c.run(day);
  const deps = m.deps ? JSON.stringify({ read: Object.fromEntries(m.deps.read.map((d) => [d, stampOf(view.over && view.over.has(d) ? null : statDay(d))])), cited: m.deps.cited }) : null;
  w.day.run(day, st ? st.size : -1, st ? st.mtime : 0, m.text, deps);
  if (m.text == null) return;
  // which plugin a generated line came from, by its first row
  const origin = new Map();
  for (const p of m.parts) for (const l of p.added) { const first = l.split('\n')[0]; (origin.get(first) || origin.set(first, []).get(first)).push(p.plugin); }
  let n = 0;
  for (const l of m.text.split(/\r?\n/)) {
    const cites = [...l.matchAll(/\*Source: ([^*]+)\*/g)].map((x) => x[1].trim());
    for (const c of cites) w.cite.run(day, sourceKey(c), c);
    if (!l.startsWith('- ')) continue;
    const x = l.match(LINE);
    const from = origin.get(l);
    w.line.run(day, n++, x[1] || null, x[2] || null, l.slice(2).replace(/\s+—\s+\*Source: [^*]*\*\s*$/, ''), cites.length ? sourceKey(cites[0]) : null, from && from.length ? from.shift() : null);
  }
}

// The index of the day files' own citations, brought up to date with the files. -> { disk: Map(day -> { size,
// mtime }), changed: [day] } (changed: files that are new, different or gone since their day was last merged)
let scanned = null;
function syncFiles({ again = false } = {}) {
  if (scanned && !again) return scanned;
  const db = store.open();
  const disk = new Map();
  for (const f of fs.existsSync(DAILY) ? fs.readdirSync(DAILY) : []) {
    if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(f)) continue;
    const st = statDay(f.slice(0, 10));
    if (st) disk.set(f.slice(0, 10), st);
  }
  const known = new Map(db.prepare('SELECT day, size, mtime FROM d.days').all().map((r) => [r.day, r]));
  const changed = [];
  for (const [day, st] of disk) { const was = known.get(day); if (!was || was.size !== st.size || was.mtime !== st.mtime) changed.push(day); }
  for (const [day, was] of known) if (was.size >= 0 && !disk.has(day)) changed.push(day);
  if (changed.length) {
    store.transaction(() => {
      const w = writersOf(db);
      for (const day of changed) {
        w.noFcites.run(day);
        if (!disk.has(day)) continue;
        let text;
        try { text = fs.readFileSync(path.join(DAILY, `${day}.md`), 'utf8'); } catch { continue; }
        for (const c of P.citedIn(text)) w.fcite.run(day, c);
      }
    });
  }
  return (scanned = { disk, changed });
}

// Brings the kept days up to date. -> the number of days made again
// again: look once more in a process that already has (after writing a day file, or a long-running one)
// report: a function given each day that reads differently now as { day, before, after } (texts; null: no such day)
// records: false leaves the exports unlooked at and merges what the store already has (run-source.js, which
// reads one export itself and wants the days as they were before)
let synced = false;
function sync({ again = false, report = null, records = true } = {}) {
  if (synced && !again) return 0;
  const db = store.open();
  if (records) ensure({ again });
  const { disk, changed } = syncFiles({ again });
  let made = 0;
  store.transaction(() => {
    const dirty = new Set(changed);
    // generated lines that changed since this checkout's days were last made (all of them, for a store made anew)
    const state = Object.fromEntries(db.prepare('SELECT key, value FROM d.daymeta').all().map((r) => [r.key, r.value]));
    const epoch = store.getMeta('epoch'), rev = Number(store.getMeta('rev') || 0);
    const since = state.epoch === epoch ? Number(state.rev || 0) : -1;
    if (since < rev) for (const r of db.prepare('SELECT DISTINCT day FROM gen_days WHERE rev > ?').all(since)) dirty.add(r.day);
    // days whose present() hooks looked at a day file that has changed since, or would get another answer now
    if (changed.length) {
      const view = fileView();
      for (const r of db.prepare('SELECT day, deps FROM d.days WHERE deps IS NOT NULL').all()) {
        if (dirty.has(r.day)) continue;
        const deps = JSON.parse(r.deps);
        if (Object.entries(deps.read || {}).some(([d, was]) => stampOf(disk.get(d)) !== was) || Object.entries(deps.cited || {}).some(([rel, was]) => (view.cited(rel) ? 1 : 0) !== was)) dirty.add(r.day);
      }
    }
    if (dirty.size) {
      const view = fileView();
      const before = report ? db.prepare('SELECT text FROM d.days WHERE day = ?') : null;
      for (const day of [...dirty].sort()) {
        const was = before ? (before.get(day) || {}).text ?? null : null;
        const m = mergeDay(day, view);
        keep(db, day, disk.get(day) || null, m, view);
        if (report && was !== m.text) report({ day, before: was, after: m.text });
        made++;
      }
    }
    const set = db.prepare('INSERT OR REPLACE INTO d.daymeta (key, value) VALUES (?, ?)');
    if (state.epoch !== epoch) set.run('epoch', epoch);
    if (since !== rev) set.run('rev', String(rev));
  });
  synced = true;
  return made;
}

// every day there is, sorted
function days() {
  sync();
  return store.open().prepare('SELECT day FROM d.days WHERE text IS NOT NULL ORDER BY day').all().map((r) => r.day);
}

// A day's markdown as it reads, or null when there is no such day. The day file is looked at each time, so an
// edit made since this process began is seen.
let textOf = null;
function dayText(day) {
  sync();
  const db = store.open();
  textOf ||= db.prepare('SELECT size, mtime, text FROM d.days WHERE day = ?');
  const fresh = (row, st) => (row ? (st ? row.size === st.size && row.mtime === st.mtime : row.size < 0) : !st);
  let row = textOf.get(day);
  if (!fresh(row, statDay(day))) {
    // the file changed under this process: the days are looked over again, since a day whose present() hook
    // read this file may read differently too
    sync({ again: true, records: false });
    row = textOf.get(day);
  }
  return row ? row.text : null;
}

// Every line the plugins make for a day, shown or not, in the order they are merged: [{ plugin, line, key, cites, also }]
function storedLines(day) {
  const order = [...plugins().keys()];
  return store.open().prepare('SELECT plugin, line, key, whole, cites, also, hook FROM gen WHERE day = ? ORDER BY plugin, n').all(day)
    .filter((r) => plugins().has(r.plugin))
    .map((r) => ({ plugin: r.plugin, ...fromRow(r) }))
    .sort((a, b) => order.indexOf(a.plugin) - order.indexOf(b.plugin));
}

// The generated lines a day shows that its file doesn't hold: [{ plugin, line }]
function generatedLines(day, view = fileView()) {
  return mergeDay(day, view).parts.flatMap((p) => p.added.map((line) => ({ plugin: p.plugin, line })));
}

// What a plugin's lines made afresh would change in the days, before anything is kept: `fresh` is renderDays() of
// the new records. -> [{ day, before, after }] for each day that would read differently (texts; null: no such day)
function preview(plugin, fresh) {
  sync();
  const old = new Map();
  for (const r of store.open().prepare('SELECT day, line, key, whole, cites, also, hook FROM gen WHERE plugin = ? ORDER BY day, n').all(plugin.id)) {
    const { day, ...row } = r;
    (old.get(day) || old.set(day, []).get(day)).push(row);
  }
  const view = fileView(), override = new Map([[plugin.id, fresh]]), out = [];
  for (const day of [...new Set([...old.keys(), ...fresh.keys()])].sort()) {
    if (JSON.stringify(old.get(day) || []) === JSON.stringify((fresh.get(day) || []).map(toRow))) continue;
    const before = dayText(day), after = mergeDay(day, view, { override }).text;
    if (before !== after) out.push({ day, before, after });
  }
  return out;
}

// The event lines two texts of a day don't share: { added, gone } (each line's first row)
function lineDiff(before, after) {
  const rows = (t) => (t || '').split(/\r?\n/).filter((l) => l.startsWith('- '));
  const count = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) || 0) + 1); return m; };
  const less = (a, b) => { const out = []; for (const [k, n] of a) for (let i = b.get(k) || 0; i < n; i++) out.push(k); return out; };
  const a = count(rows(after)), b = count(rows(before));
  return { added: less(a, b), gone: less(b, a) };
}

// A stamp that changes when any day could read differently: the generated lines' revision and the day files'
// count and size (upkeep.js asks before and after a run)
function timelineStamp() {
  let n = 0, bytes = 0;
  try { for (const f of fs.readdirSync(DAILY)) { n++; bytes += fs.statSync(path.join(DAILY, f)).size; } } catch { /* no day files */ }
  return `${store.getMeta('epoch')}:${store.getMeta('rev')}:${n}:${bytes}`;
}

module.exports = { sync, days, dayText, mergeDay, fileView, generatedLines, storedLines, generate, renderDays, preview, lineDiff, ensure, timelineStamp, plugins };
