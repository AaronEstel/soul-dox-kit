// Google Drive from Google Takeout (_raw/google/extracted/Takeout/Drive/), documents only (images and videos go
// to Immich), dated by the files' modified times, which Takeout keeps. Timeline: one line a day.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Drive');
const DOCS = new Set(['.docx', '.doc', '.pdf', '.txt', '.md', '.xlsx', '.xls', '.csv', '.pptx', '.ppt', '.epub']);

module.exports = {
  id: 'google-drive',
  name: 'Google Drive',
  describe: 'Google Takeout → Drive; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Drive',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    const walk = function* (d) {
      for (const f of fs.readdirSync(d)) {
        const full = path.join(d, f), st = fs.statSync(full);
        if (st.isDirectory()) { yield* walk(full); continue; }
        if (!DOCS.has(path.extname(f).toLowerCase())) continue;
        // a transcript or caption the kit wrote beside a file ("clip.3gp.txt"), not a document
        const of = f.replace(/(\.caption)?\.txt$/i, '');
        if (of !== f && /\.\w+$/.test(of) && fs.existsSync(path.join(d, of))) continue;
        const rel = full.slice(dir(ctx).length + 1).replace(/\\/g, '/');
        yield { id: rel, kind: 'document', time: st.mtimeMs, text: f, data: { name: f, folder: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '' }, ref: { file: ctx.rel(full) } };
      }
    };
    yield* walk(dir(ctx));
  },

  lines(records, ctx) {
    const show = records.slice(0, 5).map((r) => `"${r.data.name}"`).join(', ');
    const base = ctx.rel(dir(ctx));
    // the line cites the first file's folder
    return [{ label: 'Google Drive', text: `${records.length} doc${records.length > 1 ? 's' : ''} modified — ${show}${records.length > 5 ? ` (+${records.length - 5} more)` : ''}`, ref: { file: records[0].data.folder ? `${base}/${records[0].data.folder}/` : `${base}/` } }];
  },
};
