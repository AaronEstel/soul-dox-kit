// Google Drive's documents (images and videos go to Immich), dated by their modified times, from two places:
//   Google Takeout (_raw/google/extracted/Takeout/Drive/), whose files keep those times
//   scripts/fetch-google-drive.js (_raw/google/drive-live/): modified.jsonl, a row each time a daily look found a
//     document changed since the Takeout, with the file itself under files/
// Timeline: one line a day.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Drive');
const live = (ctx) => path.join(ctx.RAW, 'google', 'drive-live');
const DOCS = new Set(['.docx', '.doc', '.pdf', '.txt', '.md', '.xlsx', '.xls', '.csv', '.pptx', '.ppt', '.epub']);

module.exports = {
  id: 'google-drive',
  name: 'Google Drive',
  describe: 'Google Takeout → Drive, unzipped into _raw/google/extracted/; or fetch-google-drive.js (config.driveDocuments)',
  folder: ['google/extracted/Takeout/Drive', 'google/drive-live'],
  detect: (ctx) => fs.existsSync(dir(ctx)) || fs.existsSync(path.join(live(ctx), 'modified.jsonl')),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    // what the daily look saw: a row per document per modified time
    const log = path.join(live(ctx), 'modified.jsonl');
    const fetched = new Set();
    if (fs.existsSync(log)) {
      for (const l of fs.readFileSync(log, 'utf8').split('\n')) {
        if (!l.trim()) continue;
        const r = JSON.parse(l), time = Date.parse(r.modified);
        const file = path.join(live(ctx), 'files', r.path);
        fetched.add(`${r.name}|${Math.floor(time / 1000)}`);
        yield { id: `live:${r.id}@${r.modified}`, kind: 'document', time, text: r.name, data: { name: r.name, folder: r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : '', live: true }, ref: { file: ctx.rel(fs.existsSync(file) ? file : log) } };
      }
    }
    if (!fs.existsSync(dir(ctx))) return;
    const walk = function* (d) {
      for (const f of fs.readdirSync(d)) {
        const full = path.join(d, f), st = fs.statSync(full);
        if (st.isDirectory()) { yield* walk(full); continue; }
        if (!DOCS.has(path.extname(f).toLowerCase())) continue;
        // a transcript or caption the kit wrote beside a file ("clip.3gp.txt"), not a document
        const of = f.replace(/(\.caption)?\.txt$/i, '');
        if (of !== f && /\.\w+$/.test(of) && fs.existsSync(path.join(d, of))) continue;
        if (fetched.has(`${f}|${Math.floor(st.mtimeMs / 1000)}`)) continue;   // a later Takeout's copy of what the daily look saved
        const rel = full.slice(dir(ctx).length + 1).replace(/\\/g, '/');
        yield { id: rel, kind: 'document', time: st.mtimeMs, text: f, data: { name: f, folder: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '' }, ref: { file: ctx.rel(full) } };
      }
    };
    yield* walk(dir(ctx));
  },

  lines(records, ctx) {
    const show = records.slice(0, 5).map((r) => `"${r.data.name}"`).join(', ');
    // the line cites the first file's folder
    const first = records[0], base = first.data.live ? `${ctx.rel(live(ctx))}/files` : ctx.rel(dir(ctx));
    return [{ label: 'Google Drive', text: `${records.length} doc${records.length > 1 ? 's' : ''} modified — ${show}${records.length > 5 ? ` (+${records.length - 5} more)` : ''}`, ref: { file: first.data.folder ? `${base}/${first.data.folder}/` : `${base}/` } }];
  },
};
