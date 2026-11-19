// A plugin's records, kept between runs. Reading every export from scratch takes most of a minute on a large
// archive, and source-dump.js does it for each month a rollup reads, so the records are saved by month in the
// index folder (.souldox-index/records/<id>/YYYY-MM.jsonl, gitignored like the rest of it) and read back while
// nothing they came from has changed:
//   - the plugin's file and the kit's scripts/lib/ (the code that made them),
//   - soul-dox.config.js and meta/aliases.json (names and settings they were made with),
//   - every file the records cite, the two folders above each (a new thread or a new export file changes a
//     folder's date), and the plugin's own folder with what's directly in it.
// A change deeper than that which no record cites isn't seen: `source-dump.js --fresh` re-reads everything.
// What's saved is what readers use; a record's `data` (for the plugin's own lines()) is left out.

const fs = require('fs');
const path = require('path');
const { DATA, RAW, INDEX, KIT, CONFIG_FILE } = require('./paths');

const VERSION = 1;
const DIR = path.join(INDEX, 'records');
const MANY = 20000;   // more cited files than this: watch their folders instead of each file

const stat = (p) => { try { const s = fs.statSync(p); return `${s.isDirectory() ? 'd' : s.size}:${Math.round(s.mtimeMs)}`; } catch { return '-'; } };
const monthOf = (r) => (r.day || new Date(r.time).toISOString()).slice(0, 7);

// The code and settings records are made with
let codeStamp = null;
function code(plugin) {
  if (!codeStamp) {
    const lib = path.join(KIT, 'scripts', 'lib');
    codeStamp = [...fs.readdirSync(lib).map((f) => path.join(lib, f)), path.join(DATA, CONFIG_FILE), path.join(DATA, 'meta', 'aliases.json')]
      .map((f) => `${path.basename(f)}=${stat(f)}`).join(' ');
  }
  return `v${VERSION} ${path.basename(plugin.file)}=${stat(plugin.file)} ${codeStamp}`;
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

function readMeta(id) {
  try { const m = JSON.parse(fs.readFileSync(path.join(DIR, id, 'meta.json'), 'utf8')); return m.version === VERSION ? m : null; } catch { return null; }
}
const current = (meta, plugin) => Boolean(meta) && meta.code === code(plugin) && meta.files.every(([p, s]) => stat(path.join(RAW, p)) === s);

function save(plugin, ctx, records) {
  const byMonth = new Map();
  for (const r of records) {
    const { data, ...kept } = r;   // eslint-disable-line no-unused-vars
    (byMonth.get(monthOf(r)) || byMonth.set(monthOf(r), []).get(monthOf(r))).push(JSON.stringify(kept));
  }
  // written beside the old copy and swapped in, so another process never reads half of one
  const dir = path.join(DIR, plugin.id), tmp = `${dir}.${process.pid}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const [m, lines] of byMonth) fs.writeFileSync(path.join(tmp, `${m}.jsonl`), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(tmp, 'meta.json'), JSON.stringify({ version: VERSION, code: code(plugin), count: records.length, months: [...byMonth.keys()].sort(), files: watched(plugin, ctx, records) }));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
}

function load(id, months) {
  const out = [];
  for (const m of months) {
    const text = fs.readFileSync(path.join(DIR, id, `${m}.jsonl`), 'utf8');
    for (let at = 0; at < text.length;) {
      const nl = text.indexOf('\n', at);
      if (nl > at) out.push(JSON.parse(text.slice(at, nl)));
      at = nl + 1;
    }
  }
  return out;
}

// read: () => the plugin's checked records, read from its export. from/to (UTC ms) narrow what comes back to the
// months that overlap them; fresh re-reads the export whatever the saved copy says.
// A saved copy that can't be read or written (another run swapping it, a full disk) just means reading the export.
function cachedRecords(plugin, ctx, read, { from = -Infinity, to = Infinity, fresh = false } = {}) {
  // a day either side: a record with only a day sits at its noon, and callers' ranges are in local time
  const lo = Number.isFinite(from) ? new Date(from - 864e5).toISOString().slice(0, 7) : '', hi = Number.isFinite(to) ? new Date(to + 864e5).toISOString().slice(0, 7) : '9999';
  const inMonths = (m) => m >= lo && m <= hi;
  if (!fresh) {
    try {
      const meta = readMeta(plugin.id);
      if (current(meta, plugin)) return load(plugin.id, meta.months.filter(inMonths));
    } catch { /* fall through and read the export */ }
  }
  const records = read();
  try { save(plugin, ctx, records); } catch (e) { if (process.env.SOULDOX_DEBUG) console.error(`record cache (${plugin.id}): ${e.message}`); }
  // in the order a saved copy gives them (by month, then as the plugin read them), so both ways print the same
  const byMonth = new Map();
  for (const r of records) (byMonth.get(monthOf(r)) || byMonth.set(monthOf(r), []).get(monthOf(r))).push(r);
  return [...byMonth.keys()].sort().filter(inMonths).flatMap((m) => byMonth.get(m));
}

module.exports = { cachedRecords, DIR };
