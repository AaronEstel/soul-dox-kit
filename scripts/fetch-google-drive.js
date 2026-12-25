#!/usr/bin/env node
// Google Drive's documents as they change, between Takeouts (or in place of Drive in a Takeout, which is most of
// its size): lists the Drive through a read-only rclone remote, and for every document modified since the last
// Takeout's copy that it hasn't seen at that modified time
//   - appends a row to _raw/google/drive-live/modified.jsonl ({ id, path, name, modified, size }), from which
//     sources/google-drive.js makes the day's "docs modified" line, and
//   - downloads the file to _raw/google/drive-live/files/<its path in Drive> (Google Docs, Sheets and Slides as
//     .docx, .xlsx and .pptx, as a Takeout has them), over the last copy. List that folder in config.documents
//     for the text to reach source-dump.js and search.
// A document edited on several days gets a row for each day a run saw it changed, so run it daily.
//
// Only documents (the extensions below); pictures and videos belong in the photo library. Nothing in Drive is
// changed. In soul-dox.config.js:
//   driveDocuments: { remote: 'gdrive-ro:', exclude: ['/backups/**'], maxMB: 50, rclone: 'C:/tools/rclone.exe' }
// remote: an rclone remote with the drive.readonly scope (the one driveExports uses will do). exclude: rclone
// filter patterns for folders to leave alone; Takeout/ and Meta's export folders always are. maxMB: larger files
// are listed but not downloaded.
//
// Usage: node scripts/fetch-google-drive.js [--dry] [--no-read] [--since=YYYY-MM-DD]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');

const cfg = config.driveDocuments || {};
if (!cfg.remote) { console.log('Drive documents: no driveDocuments.remote in soul-dox.config.js'); process.exit(0); }
const REMOTE = cfg.remote.endsWith(':') || cfg.remote.endsWith('/') ? cfg.remote : `${cfg.remote}/`;
const RCLONE = cfg.rclone || (config.driveExports || {}).rclone || (config.backup || {}).rclone || 'rclone';
const MAX = (cfg.maxMB || 50) * 2 ** 20;
const dry = process.argv.includes('--dry');
const sinceArg = (process.argv.find((a) => a.startsWith('--since=')) || '').slice(8);

const DOCS = ['docx', 'doc', 'pdf', 'txt', 'md', 'xlsx', 'xls', 'csv', 'pptx', 'ppt', 'epub', 'rtf', 'odt'];
const OUT = path.join(RAW, 'google', 'drive-live'), FILES = path.join(OUT, 'files');
const LOG = path.join(OUT, 'modified.jsonl'), STATE = path.join(OUT, 'state.json');
const TAKEOUT = path.join(RAW, 'google', 'extracted', 'Takeout', 'Drive');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const rclone = (args) => {
  const r = spawnSync(RCLONE, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.error) throw new Error(`couldn't run rclone (${r.error.message})`);
  if (r.status !== 0) throw new Error((r.stderr || '').trim().split('\n').pop() || 'rclone failed');
  return r.stdout;
};

// the newest document in the Takeout's copy of Drive: what changed after it is what a Takeout hasn't brought
function takeoutNewest() {
  let newest = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (DOCS.includes(path.extname(e.name).slice(1).toLowerCase())) newest = Math.max(newest, fs.statSync(full).mtimeMs);
    }
  };
  if (fs.existsSync(TAKEOUT)) walk(TAKEOUT);
  return newest;
}

try {
  const state = readJson(STATE, {});
  if (sinceArg) state.since = new Date(`${sinceArg}T00:00:00Z`).toISOString();
  if (!state.since) state.since = new Date(takeoutNewest()).toISOString();
  const since = Date.parse(state.since);

  const seen = new Set();
  if (fs.existsSync(LOG)) for (const l of fs.readFileSync(LOG, 'utf8').split('\n')) if (l.trim()) { const r = JSON.parse(l); seen.add(`${r.id}@${r.modified}`); }

  // exclusions first, then the document types, then nothing else
  const filters = ['- /Takeout/**', '- /meta-*/**', ...(cfg.exclude || []).map((p) => `- ${p}`), ...DOCS.map((e) => `+ *.${e}`), '- *'];
  const listed = JSON.parse(rclone(['lsjson', REMOTE, '-R', '--files-only', '--ignore-case', ...filters.flatMap((f) => ['--filter', f])]) || '[]');
  const fresh = listed.filter((f) => Date.parse(f.ModTime) > since && !seen.has(`${f.ID || f.Path}@${f.ModTime}`)).sort((a, b) => a.ModTime.localeCompare(b.ModTime));
  const get = fresh.filter((f) => !(f.Size > MAX));

  if (dry) {
    console.log(`Drive documents: ${listed.length} in Drive, ${fresh.length} modified since ${state.since.slice(0, 10)} and not yet saved${fresh.length - get.length ? ` (${fresh.length - get.length} too large to download)` : ''}`);
    for (const f of fresh) console.log(`  ${f.ModTime.slice(0, 16).replace('T', ' ')}  ${f.Path}`);
    process.exit(0);
  }

  fs.mkdirSync(FILES, { recursive: true });
  if (get.length) {
    const list = path.join(os.tmpdir(), `souldox-drive-${process.pid}.txt`);
    fs.writeFileSync(list, get.map((f) => f.Path).join('\n') + '\n');
    try { rclone(['copy', REMOTE, FILES, '--files-from-raw', list]); } finally { fs.rmSync(list, { force: true }); }
  }
  const rows = fresh.map((f) => ({ id: f.ID || f.Path, path: f.Path, name: f.Name, modified: f.ModTime, size: f.Size, ...(f.Size > MAX ? { notSaved: 'too large' } : {}) }));
  if (rows.length) fs.appendFileSync(LOG, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(STATE, JSON.stringify({ ...state, checked: new Date().toISOString(), listed: listed.length }, null, 2));
  console.log(`Drive documents: ${rows.length} modified since the last look${rows.length ? ` (${rows.slice(0, 5).map((r) => r.name).join(', ')}${rows.length > 5 ? `, +${rows.length - 5} more` : ''})` : ''}`);

  if (rows.length && !process.argv.includes('--no-read')) {
    for (const id of ['google-drive', ...((config.documents || []).length ? ['documents'] : [])]) spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), id], { stdio: 'inherit' });
  }
} catch (e) {
  console.error(`Drive documents: ${e.message}`);
  process.exit(1);
}
