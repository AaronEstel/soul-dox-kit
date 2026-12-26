// The archive's structured store, in .souldox-index/. Two SQLite files:
//
// archive.db, made from the exports in _raw/ and shared by every checkout of the data repo:
//   records     every source plugin's records (docs/plugins.md), with their `data`: what readers print
//               (source-dump.js, the media list, stats.js) and what day lines are made from
//   gen         the day lines each plugin's records make (lib/days.js), masked, as lib/plugins.js render() gives
//               them; gen_days says which days changed when, gen_plugins what each plugin's were made with
// days-<checkout>.db, one per checkout (a worktree's day files differ from the main checkout's), attached as `d`:
//   days        every day as it reads: the day file's text with the generated lines it doesn't already have
//               (lib/days.js), and what that text was made from
//   cites       every "*Source: …*" in those days, by day and by source: what rollup-status.js and upkeep.js count
//   lines       their event lines (label, time, text, and the plugin a generated one came from)
//   fcites      the citations in the day FILES alone, for a plugin's present() hook
//
// Everything in it is derived: records and gen from the exports (and the records kept from earlier exports, which
// are files under _raw/ too: see "kept records" below), the rest from those and timeline/daily/. Nothing
// is edited here by hand and it is never committed; delete the files and the next command builds them again
// (reading every export takes minutes).
//
// Records are read from the export again when anything they came from has changed:
//   - the plugin's file and the files it requires (the code that made them),
//   - soul-dox.config.js, and the names it got from meta/aliases.json: the lookups it made through ctx.aliases
//     are kept with their answers, so an alias added for someone else changes nothing; a plugin whose code reads
//     aliases.json itself is re-read whenever that file changes,
//   - every file the records cite, the two folders above each (a new thread or a new export file changes a
//     folder's date), the plugin's own folder with what's directly in it, and its file of kept records
//     (_raw/kept/<id>.jsonl: records an export no longer has; see "kept records" below).
// A change deeper than that which no record cites isn't seen: `source-dump.js --fresh` re-reads everything.
// A record's `data` is kept apart from its other fields and only parsed for making lines.
//
// Uses node:sqlite, which is part of Node from 22.13 on; no package to install.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA, RAW, INDEX, KIT } = require('./paths');

const SCHEMA = 7;
const FILE = path.join(INDEX, 'archive.db');
const sha = (text) => crypto.createHash('sha1').update(text).digest('hex');
// this checkout's own file: its day files are not another checkout's
const DAYS_FILE = path.join(INDEX, `days-${sha(process.platform === 'win32' ? DATA.toLowerCase() : DATA).slice(0, 10)}.db`);
// month -> how many of its chat images have a caption (written by media-list.js; read by tallyByMonth)
const CAPTIONS_FILE = path.join(INDEX, 'captions-by-month.json');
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
      DROP TABLE IF EXISTS gen; DROP TABLE IF EXISTS gen_days; DROP TABLE IF EXISTS gen_plugins;
      CREATE TABLE records (
        plugin TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
        ms INTEGER NOT NULL,          -- UTC milliseconds (noon of its day, for a record with only a day)
        day TEXT NOT NULL,            -- the day it is filed under: the owner's local day at the time
        thread TEXT, author TEXT, text TEXT,
        file TEXT, locator TEXT,      -- where it came from (ref.file, ref.locator)
        shadowed INTEGER NOT NULL DEFAULT 0, detail INTEGER NOT NULL DEFAULT 0,
        rest TEXT NOT NULL,           -- the record's other fields as JSON (attachments, links, people, …)
        data TEXT,                    -- its \`data\` as JSON: what the plugin's lines() reads
        PRIMARY KEY (plugin, id));
      CREATE INDEX records_time ON records (plugin, ms);
      -- one day's records in the order they were read, for making that day's lines
      CREATE INDEX records_day ON records (plugin, day);
      -- who said how much in which conversation and when, answered from the index alone (stats.js)
      CREATE INDEX records_talk ON records (day, thread, author, plugin, kind, shadowed);
      CREATE TABLE plugins (plugin TEXT PRIMARY KEY, code TEXT NOT NULL, files TEXT NOT NULL, aliases TEXT NOT NULL, count INTEGER NOT NULL, built TEXT NOT NULL);
      -- a plugin's rendered lines for a day, in order: the line, the text that recognizes it in a day file (key;
      -- whole: the key is the line itself), dedupe 'file''s citation, seenAs texts (also, JSON), and whether it
      -- has a replaces() hook, which can't be stored (lib/days.js runs lines() again for that day)
      CREATE TABLE gen (plugin TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, line TEXT NOT NULL, key TEXT NOT NULL,
        whole INTEGER NOT NULL DEFAULT 0, cites TEXT, also TEXT, hook INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (plugin, day, n));
      CREATE INDEX gen_day ON gen (day);
      -- rev: the store's revision when that plugin's lines for that day last changed (n: how many it has now)
      CREATE TABLE gen_days (plugin TEXT NOT NULL, day TEXT NOT NULL, rev INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (plugin, day));
      CREATE INDEX gen_days_rev ON gen_days (rev);
      CREATE INDEX gen_days_day ON gen_days (day);
      CREATE TABLE gen_plugins (plugin TEXT PRIMARY KEY, stamp TEXT NOT NULL, aliases TEXT NOT NULL, lines INTEGER NOT NULL, built TEXT NOT NULL);
      INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', '${SCHEMA}');
      INSERT OR REPLACE INTO meta (key, value) VALUES ('epoch', '${crypto.randomBytes(8).toString('hex')}');
      INSERT OR REPLACE INTO meta (key, value) VALUES ('rev', '0');`);
  }
  attachDays(db);
  // the month files the first record cache kept, before the store
  try { fs.rmSync(path.join(INDEX, 'records'), { recursive: true, force: true }); } catch { /* in use: next time */ }
  return db;
}

// This checkout's days, as schema `d` of the same connection (so one query can look at both)
function attachDays(d) {
  d.prepare('ATTACH DATABASE ? AS d').run(DAYS_FILE);
  d.exec('PRAGMA d.journal_mode = WAL; PRAGMA d.synchronous = OFF; CREATE TABLE IF NOT EXISTS d.daymeta (key TEXT PRIMARY KEY, value TEXT)');
  const v = d.prepare("SELECT value FROM d.daymeta WHERE key = 'schema'").get();
  if (!v || Number(v.value) !== SCHEMA) {
    d.exec(`
      DROP TABLE IF EXISTS d.days; DROP TABLE IF EXISTS d.cites; DROP TABLE IF EXISTS d.lines; DROP TABLE IF EXISTS d.fcites;
      -- size and mtime: the day file the text was made from (size -1: there is none). text NULL: no such day (a
      -- day whose generated lines are all recorded elsewhere). deps: what a present() hook looked at.
      CREATE TABLE d.days (day TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, text TEXT, deps TEXT);
      CREATE TABLE d.cites (day TEXT NOT NULL, source TEXT NOT NULL, cite TEXT NOT NULL);
      CREATE INDEX d.cites_day ON cites (day);
      CREATE INDEX d.cites_source ON cites (source, day);
      -- origin: the plugin whose generated line it is; NULL for a line the day file holds
      CREATE TABLE d.lines (day TEXT NOT NULL, n INTEGER NOT NULL, time TEXT, label TEXT, text TEXT NOT NULL, source TEXT, origin TEXT, PRIMARY KEY (day, n));
      CREATE INDEX d.lines_label ON lines (label, day);
      CREATE TABLE d.fcites (day TEXT NOT NULL, cite TEXT NOT NULL);
      CREATE INDEX d.fcites_day ON fcites (day);
      DELETE FROM d.daymeta;
      INSERT INTO d.daymeta (key, value) VALUES ('schema', '${SCHEMA}');`);
    d.prepare("INSERT INTO d.daymeta (key, value) VALUES ('root', ?)").run(DATA);
    tidyCheckouts();
  }
}
// The day indexes of checkouts that are gone (a worktree removed) go too. Looked at when a new one is made.
function tidyCheckouts() {
  let sqlite;
  try { sqlite = require('node:sqlite'); } catch { return; }
  for (const f of fs.readdirSync(INDEX)) {
    if (!/^days-[0-9a-f]+\.db$/.test(f) || path.join(INDEX, f) === DAYS_FILE) continue;
    try {
      const other = new sqlite.DatabaseSync(path.join(INDEX, f), { readOnly: true });
      let root;
      try { root = (other.prepare("SELECT value FROM daymeta WHERE key = 'root'").get() || {}).value; } finally { other.close(); }
      if (root && !fs.existsSync(root)) for (const ext of ['', '-wal', '-shm']) fs.rmSync(path.join(INDEX, f + ext), { force: true });
    } catch { /* in use, or not one of ours: left alone */ }
  }
}

let depth = 0;
function transaction(fn) {
  const d = open();
  if (depth) return fn(d);   // already inside one
  d.exec('BEGIN IMMEDIATE');
  depth++;
  try { const r = fn(d); d.exec('COMMIT'); return r; } catch (e) { try { d.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; } finally { depth--; }
}
const getMeta = (key) => (open().prepare('SELECT value FROM meta WHERE key = ?').get(key) || {}).value;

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
// former names are applied to lines and dumps, never stored with a record) or used only by other tools. Changing
// a masking rule doesn't make every export be read again; it does make the day lines again (lib/days.js).
const AFTER_RECORDS = ['pii', 'formerNames', 'upkeep', 'rollup', 'orbit', 'captionHost', 'FILE', 'context'];
const hashOf = (value) => sha(JSON.stringify(value, (k, v) => (v instanceof RegExp || typeof v === 'function' ? String(v) : v))).slice(0, 12);
let settingsHash = null;
function settings() {
  if (!settingsHash) {
    const config = require('./config');
    settingsHash = hashOf(Object.fromEntries(Object.entries(config).filter(([k]) => !AFTER_RECORDS.includes(k))));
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
  // the records kept from earlier reads (below): a change there changes what the store should hold
  if (plugin.keep !== false) paths.add(`kept/${plugin.id}.jsonl`);
  return [...paths].sort().map((p) => [p, stat(path.join(RAW, p))]);
}

// What a plugin's records took from meta/aliases.json. A plugin whose code (or a file it loads) reads the file
// itself depends on all of it: { file: stat }. Otherwise only on the lookups it made: { lookups: { key: answer } }.
const ALIASES = path.join(DATA, 'meta', 'aliases.json');
const readsAliases = new Map();
function ownAliases(plugin) {
  if (!readsAliases.has(plugin.id)) readsAliases.set(plugin.id, loadedBy(plugin.file).some((f) => { try { return f !== __filename && !/[\\/](plugins|days)\.js$/.test(f) && fs.readFileSync(f, 'utf8').includes('aliases.json'); } catch { return false; } }));
  return readsAliases.get(plugin.id);
}
const aliasState = (plugin, log) => (ownAliases(plugin) ? { file: stat(ALIASES) } : { lookups: Object.fromEntries(log || []) });
// whether the names looked up then would come out the same now
function lookupsCurrent(ctx, lookups) {
  for (const [key, was] of Object.entries(lookups || {})) {
    const [platform, handle] = key.split('\u0001');
    const name = ctx.aliases.name(platform, handle);
    if ((name ? `${name}\u0001${ctx.aliases.slug(platform, handle)}` : '') !== was) return false;
  }
  return true;
}
function aliasesCurrent(plugin, ctx, saved) {
  if (saved.file !== undefined || ownAliases(plugin)) return saved.file === stat(ALIASES);
  return lookupsCurrent(ctx, saved.lookups);
}

// Whether the store's records for a plugin are what its export would give now. Asked once per run: the answer
// costs a look at every file the records cite.
const currency = new Map();
function current(plugin, ctx) {
  if (!currency.has(plugin.id)) {
    const row = open().prepare('SELECT code, files, aliases FROM plugins WHERE plugin = ?').get(plugin.id);
    const why = !row ? 'never read' : row.code !== code(plugin) ? 'its code or the config changed'
      : (JSON.parse(row.files).find(([p, s]) => stat(path.join(RAW, p)) !== s) || [null])[0] || (aliasesCurrent(plugin, ctx, JSON.parse(row.aliases)) ? null : 'a name in meta/aliases.json changed');
    if (why && process.env.SOULDOX_DEBUG) console.error(`store (${plugin.id}): read again: ${why}`);
    currency.set(plugin.id, !why);
  }
  return currency.get(plugin.id);
}
// a process that stays up asks again now and then
const recheck = () => currency.clear();

// A record as its row, and back. `rest` is whatever the columns don't hold (time or day, attachments, links,
// people, …); `data` is kept apart, since only lines() wants it.
function pack(pluginId, r) {
  // eslint-disable-next-line no-unused-vars
  const { data, source, id, kind, thread, author, text, ref, shadowed, detail, ...rest } = r;
  const { file, locator, ...refRest } = ref;
  if (locator !== undefined && typeof locator !== 'string') refRest.locator = locator;
  if (shadowed !== undefined && shadowed !== true) rest.shadowed = shadowed;
  if (detail !== undefined && detail !== true) rest.detail = detail;
  if (Object.keys(refRest).length) rest.ref = refRest;
  if (text !== undefined && typeof text !== 'string') rest.text = text;
  return {
    plugin: pluginId, id: String(id), kind: String(kind), ms: msOf(r), day: dayOf(r), thread: thread ?? null, author: author ?? null,
    text: typeof text === 'string' ? text : null, file, locator: typeof locator === 'string' ? locator : null,
    shadowed: shadowed === true ? 1 : 0, detail: detail === true ? 1 : 0, rest: JSON.stringify(rest), data: data === undefined ? null : JSON.stringify(data),
  };
}
function revive(row, withData = false) {
  const rest = JSON.parse(row.rest);
  const r = { source: row.plugin, id: row.id, kind: row.kind };
  if (row.thread != null) r.thread = row.thread;
  if (row.author != null) r.author = row.author;
  if (row.text != null) r.text = row.text;
  if (row.shadowed) r.shadowed = true;
  if (row.detail) r.detail = true;
  Object.assign(r, rest);
  r.ref = { file: row.file, ...(row.locator == null ? {} : { locator: row.locator }), ...(rest.ref || {}) };
  if (withData && row.data != null) r.data = JSON.parse(row.data);
  return r;
}
// Records as the store would give them back, without storing them: what lines() will see (run-source.js --dry)
const asStored = (pluginId, records) => records.map((r) => revive(pack(pluginId, r), true));

const COLUMNS = ['plugin', 'id', 'kind', 'ms', 'day', 'thread', 'author', 'text', 'file', 'locator', 'shadowed', 'detail', 'rest', 'data'];
function save(plugin, ctx, records, aliasLog) {
  transaction((d) => {
    d.prepare('DELETE FROM records WHERE plugin = ?').run(plugin.id);
    const add = d.prepare(`INSERT INTO records (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`);
    for (const r of records) { const row = pack(plugin.id, r); add.run(...COLUMNS.map((c) => row[c])); }
    d.prepare('INSERT OR REPLACE INTO plugins (plugin, code, files, aliases, count, built) VALUES (?, ?, ?, ?, ?, ?)')
      .run(plugin.id, code(plugin), JSON.stringify(watched(plugin, ctx, records)), JSON.stringify(aliasState(plugin, aliasLog)), records.length, new Date().toISOString());
    d.prepare('DELETE FROM meta WHERE key = ?').run(`refused:${plugin.id}`);
  });
  currency.set(plugin.id, true);
}

// ---------------------------------------------------------------------------------------------- kept records
// An export can come back with less than it had: a service deletes old activity, a conversation is gone from the
// next download, a tool the plugin needs wasn't there for one run. The timeline doesn't lose history for that.
// Records a read lacks that an earlier read had are written to _raw/kept/<plugin id>.jsonl, one JSON record per
// line with its `data` and a `keptAt` date, and a plugin's records are what read() yields plus every kept record
// the read doesn't have. The kept files sit with the exports, so they are backed up with them and a store built
// from nothing has them again. It all happens here, where the store takes a fresh read, so run-source.js, a
// reader's automatic re-read and --fresh behave alike.
//
// Which record is "the same one" in two reads: its id, where ids come from the export (a message's own id, a
// file's path). A plugin whose ids are positions in the export (`${i}`) says identity: 'content': the same kind,
// time, text and links then (and `data`, for a record with neither text nor links), counted when several are
// alike. Those are only looked for when the export's files changed since the last read: with the same files, a
// different result comes from the code, the config or a name in aliases.json, and simply replaces the old one.
//
// A read that lacks more than half of what the last one had is not taken at all (an export moved, ids changed
// by an edit): the store stays as it was until run-source.js <id> --keep or --accept says which is meant.
// keep: false on a plugin turns all of this off: its export mirrors something that is meant to shrink (a photo
// library whose duplicates get merged), and what leaves it leaves the timeline.
const keptFile = (id) => path.join(RAW, 'kept', `${id}.jsonl`);
const keptRel = (id) => `_raw/kept/${id}.jsonl`;
const byContent = (plugin) => plugin.identity === 'content';

// a plugin's kept records, as written (each with its keptAt)
function readKept(plugin) {
  let text;
  try { text = fs.readFileSync(keptFile(plugin.id), 'utf8'); } catch { return []; }
  const out = [], seen = new Set();
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    let r;
    try { r = JSON.parse(l); } catch { continue; }
    if (!r || r.id == null || !r.ref || seen.has(String(r.id))) continue;
    seen.add(String(r.id));
    out.push(r);
  }
  return out;
}
function writeKept(plugin, records) {
  const file = keptFile(plugin.id);
  if (!records.length) { fs.rmSync(file, { force: true }); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
}

// What tells a record apart, for each of a list in read order: [ident]. By content, the n-th of several alike is "key#n".
// fields: (item) => { id, kind, ms, text, links, data (as JSON text) }
function idents(plugin, items, fields) {
  if (!byContent(plugin)) return items.map((x) => String(x.id));
  const seen = new Map();
  return items.map((x) => {
    const f = fields(x);
    const key = sha(JSON.stringify([f.kind, f.ms, f.text || '', f.links || '', f.text || f.links ? '' : f.data || ''])).slice(0, 20);
    const n = seen.get(key) || 0;
    seen.set(key, n + 1);
    return `${key}#${n}`;
  });
}
const ofRecord = (r) => ({ id: r.id, kind: String(r.kind), ms: msOf(r), text: typeof r.text === 'string' ? r.text : '', links: (r.links || []).join(' '), data: r.data === undefined ? '' : JSON.stringify(r.data) });
const ofRow = (row) => ({ id: row.id, kind: row.kind, ms: row.ms, text: row.text || '', links: row.rest.includes('"links"') ? (JSON.parse(row.rest).links || []).join(' ') : '', data: row.data || '' });

// The records to store for a fresh read: the read, plus the kept records it lacks. Records the last read had
// and this one lacks are kept first (written to the kept file unless write is false, for a dry run).
// mode: 'keep' (keep whatever is missing, however much) | 'accept' (keep nothing new) | null (refuse a read that
// lacks more than half); forget: a Set of kept ids to drop, or true for all of them.
// -> { records, kept: how many were newly kept, inUse: kept records the read lacks, refused: null | { missing, had, read } }
function settle(plugin, fresh, { mode = null, forget = null, write = true } = {}) {
  if (plugin.keep === false) return { records: fresh, kept: 0, inUse: 0, refused: null };
  let kept = readKept(plugin);
  if (forget) {
    const left = kept.filter((r) => forget !== true && !forget.has(String(r.id)));
    if (write && left.length !== kept.length) writeKept(plugin, left);
    kept = left;
  }
  const keptIdent = (r) => (byContent(plugin) ? String(r.id).replace(/^kept:/, '') : String(r.id));
  const have = new Set(idents(plugin, fresh, ofRecord));
  const inFile = new Set(kept.map(keptIdent));
  // what the store took from its last read (its own kept rows aside) and this read lacks
  const d = open();
  const was = d.prepare('SELECT files FROM plugins WHERE plugin = ?').get(plugin.id);
  const sameExport = was && JSON.parse(was.files).every(([p, s]) => p.startsWith('kept/') || stat(path.join(RAW, p)) === s);
  let lost = [], had = 0;
  // (the same export read again by changed code loses nothing; but a refused read leaves the export noted as it
  // now is, so --keep after a refusal must still look at what the store has)
  if (was && !(byContent(plugin) && sameExport && mode !== 'keep')) {
    const rows = d.prepare(`SELECT ${byContent(plugin) ? 'id, kind, ms, text, rest, data' : 'id'} FROM records WHERE plugin = ? AND json_extract(rest, '$.keptAt') IS NULL ORDER BY rowid`).all(plugin.id);
    const ids = idents(plugin, rows, ofRow);
    had = rows.length;
    lost = rows.map((row, i) => ({ id: row.id, ident: ids[i] })).filter((x) => !have.has(x.ident) && !inFile.has(x.ident) && !(forget && (forget === true || forget.has(String(x.id)))));
  }
  let newly = 0;
  if (lost.length && mode !== 'accept') {
    if (mode !== 'keep' && lost.length > had / 2) return { records: fresh, kept: 0, inUse: 0, refused: { missing: lost.length, had, read: fresh.length } };
    const get = d.prepare('SELECT * FROM records WHERE plugin = ? AND id = ?');
    const today = new Date().toISOString().slice(0, 10);
    const more = lost.map(({ id, ident }) => {
      // eslint-disable-next-line no-unused-vars
      const { source, ...r } = revive(get.get(plugin.id, id), true);
      return { ...r, ...(byContent(plugin) ? { id: `kept:${ident}` } : {}), keptAt: today };
    });
    if (write) { fs.mkdirSync(path.dirname(keptFile(plugin.id)), { recursive: true }); fs.appendFileSync(keptFile(plugin.id), more.map((r) => `${JSON.stringify(r)}\n`).join('')); }
    kept = kept.concat(more);
    newly = more.length;
  }
  const extra = kept.filter((r) => !have.has(keptIdent(r))).map((r) => ({ source: plugin.id, ...r }));
  return { records: extra.length ? fresh.concat(extra) : fresh, kept: newly, inUse: extra.length, refused: null };
}

const named = (plugin) => plugin.name || plugin.id;
const keptNote = (plugin, n) => `${named(plugin)}: ${n} record${n === 1 ? '' : 's'} an earlier read had ${n === 1 ? 'is' : 'are'} missing from this one; kept (${keptRel(plugin.id)})`;
const refusedNote = (plugin, r) => `${named(plugin)}: this read has ${r.read} record${r.read === 1 ? '' : 's'} and lacks ${r.missing} of the ${r.had} the last one had (more than half), so it was not taken: `
  + `the store and the day lines stay as they were. If the export is where it should be and the read is right, run-source.js ${plugin.id} --keep takes it and keeps the missing records; `
  + `run-source.js ${plugin.id} --accept takes it as it is (the missing records and their lines go).`;

// A refused read leaves the records alone but notes the export as it now is, so it isn't read again by every
// command until something changes; each run is reminded instead.
function hold(plugin, ctx, records, aliasLog, note) {
  transaction((d) => {
    d.prepare('UPDATE plugins SET code = ?, files = ?, aliases = ? WHERE plugin = ?').run(code(plugin), JSON.stringify(watched(plugin, ctx, records)), JSON.stringify(aliasState(plugin, aliasLog)), plugin.id);
    d.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(`refused:${plugin.id}`, note);
  });
  currency.set(plugin.id, true);
}
const reminded = new Set();
function remind(plugin) {
  if (reminded.has(plugin.id)) return;
  reminded.add(plugin.id);
  const note = getMeta(`refused:${plugin.id}`);
  if (note) console.error(note);
}

// Reads a plugin's export (read: () => its checked records) and stores the records, with the kept ones it lacks.
// -> { records: as read, kept: how many were newly kept, inUse: kept records the read lacks (those among them),
//      note: what to say about the newly kept, or null }
// A read that lacks more than half of the last one throws an error with `refused` set, and stores nothing.
// The names it asks ctx.aliases for while reading are noted, to know later whether they'd still come out the same.
function refresh(plugin, ctx, read, { mode = null, forget = null } = {}) {
  const aliasLog = (ctx.aliasLog = new Map());
  let records;
  try { records = read(); } finally { delete ctx.aliasLog; }
  const s = settle(plugin, records, { mode, forget });
  if (s.refused) {
    const note = refusedNote(plugin, s.refused);
    hold(plugin, ctx, records, aliasLog, note);
    reminded.add(plugin.id);
    throw Object.assign(new Error(note), { refused: s.refused });
  }
  save(plugin, ctx, s.records, aliasLog);
  return { records, kept: s.kept, inUse: s.inUse, note: s.kept ? keptNote(plugin, s.kept) : null };
}

// read: () => the plugin's checked records, read from its export. from/to (UTC ms) narrow what comes back (a day
// either side: callers' ranges are in local time); fresh re-reads the export whatever the store holds.
// A store that can't be read or written (a full disk, a lock that never clears) just means reading the export.
// A re-read that had to keep records says so on stderr; one that was refused says so and the stored records are
// served. These have no `data`.
function cachedRecords(plugin, ctx, read, { from = -Infinity, to = Infinity, fresh = false } = {}) {
  const lo = Number.isFinite(from) ? from - DAY : -8.64e15, hi = Number.isFinite(to) ? to + DAY : 8.64e15;
  const load = () => open().prepare('SELECT * FROM records WHERE plugin = ? AND ms >= ? AND ms < ? ORDER BY rowid').all(plugin.id, lo, hi).map((row) => revive(row));
  if (!fresh) {
    try { if (current(plugin, ctx)) { remind(plugin); return load(); } } catch (e) { if (process.env.SOULDOX_DEBUG) console.error(`store (${plugin.id}): ${e.message}`); }
  }
  let records = null;
  try {
    const r = refresh(plugin, ctx, () => (records = read()));
    if (r.note) console.error(r.note);
    return load();
  } catch (e) {
    if (e.refused) { console.error(e.message); return load(); }
    if (!records) throw e;
    if (process.env.SOULDOX_DEBUG) console.error(`store (${plugin.id}): ${e.message}`);
  }
  return records.filter((r) => msOf(r) >= lo && msOf(r) < hi);
}

// One day's records of a plugin as lines() wants them (with data), in the order they were read
function dayRecords(pluginId, day) {
  return open().prepare('SELECT * FROM records WHERE plugin = ? AND day = ? ORDER BY rowid').all(pluginId, day).map((row) => revive(row, true));
}
// Every day of a plugin's records in turn: fn(day, records). One day is held at a time.
function eachDay(pluginId, fn) {
  let day = null, batch = [];
  for (const row of open().prepare('SELECT * FROM records WHERE plugin = ? ORDER BY day, rowid').iterate(pluginId)) {
    if (row.day !== day) { if (batch.length) fn(day, batch); day = row.day; batch = []; }
    batch.push(revive(row, true));
  }
  if (batch.length) fn(day, batch);
}

// ---------------------------------------------------------------------------------------------- the days
// A day as it reads is its day file plus the lines generated for it (lib/days.js, loaded when first asked: it
// needs lib/plugins.js, which needs this file). Each of these brings the days up to date first: only the days whose
// file, or whose generated lines, changed are made again.
const merged = () => require('./days');

// -> the number of days made again
const syncDays = (options) => merged().sync(options);
// every day there is, sorted: 'YYYY-MM-DD'
const days = () => merged().days();
// a day's markdown, or null when there is no such day
const dayText = (day) => merged().dayText(day);

// month ('YYYY-MM') -> { days, sources: { key: count } }, for every month with days
function tallyByMonth() {
  syncDays();
  const d = open(), out = new Map();
  for (const r of d.prepare('SELECT substr(day, 1, 7) AS m, count(*) AS n FROM days WHERE text IS NOT NULL GROUP BY m').all()) out.set(r.m, { days: r.n, sources: {} });
  for (const r of d.prepare('SELECT substr(day, 1, 7) AS m, source, count(*) AS n FROM cites GROUP BY m, source').all()) if (out.has(r.m)) out.get(r.m).sources[r.source] = r.n;
  // Captions of chat images add no line, but change what a day's conversations say, so they count as a source of
  // their own ("captions"): a month whose pictures get captioned after its summary was written goes stale.
  // media-list.js keeps the counts (CAPTIONS_FILE); without that file nothing is added.
  try {
    for (const [m, n] of Object.entries(JSON.parse(fs.readFileSync(CAPTIONS_FILE, 'utf8')))) if (n && out.has(m)) out.get(m).sources.captions = n;
  } catch { /* never counted */ }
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

module.exports = {
  open, transaction, getMeta, cachedRecords, refresh, settle, readKept, keptNote, refusedNote, current, recheck, asStored, dayRecords, eachDay, lookupsCurrent, loadedBy, stat, hashOf, sha,
  syncDays, days, dayText, tallyByMonth, CAPTIONS_FILE, citedFiles, lastDayBySource, all, FILE, DAYS_FILE, AFTER_RECORDS,
};
