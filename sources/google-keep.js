// Google Keep, from Google Takeout (_raw/google/extracted/Takeout/Keep/*.json). One record per note, on the day it
// was made; trashed notes are left out of the timeline. Long notes (over 300 characters) are also saved to
// memory/keep/<note>.md once, as context documents.

const fs = require('fs');
const path = require('path');
const { localStamp } = require('../scripts/lib/local-time');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Keep');
const truncate = (t, max) => (!t || t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')}…`);

module.exports = {
  id: 'google-keep',
  name: 'Google Keep',
  describe: 'Google Takeout → Keep; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Keep',
  family: 'keep',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  dump: 'posts',

  *read(ctx) {
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.endsWith('.json'))) {
      const n = JSON.parse(fs.readFileSync(path.join(dir(ctx), f), 'utf8'));
      const usec = n.createdTimestampUsec || n.userEditedTimestampUsec;
      if (!usec) continue;
      const list = (n.listContent || []).map((i) => `${i.isChecked ? '[x]' : '[ ]'} ${i.text}`).join('\n');
      const flat = n.textContent ? n.textContent.replace(/\s+/g, ' ').trim() : n.listContent ? n.listContent.map((i) => `${i.isChecked ? '☑' : '☐'} ${i.text}`).join('; ') : '';
      yield {
        id: f, kind: 'note', time: Math.floor(usec / 1000),
        thread: `Keep note "${n.title || ''}"`, text: `\n${[n.textContent, list].filter(Boolean).join('\n')}`,
        data: { title: n.title || '', flat, trashed: Boolean(n.isTrashed), full: n.textContent || flat, file: f },
        ref: { file: ctx.rel(path.join(dir(ctx), f)) },
      };
    }
  },

  lines(records) {
    return records.filter((r) => !r.data.trashed && r.data.flat)
      .map((r) => ({ label: 'Google Keep', text: `${r.data.title ? `"${r.data.title}" — ` : ''}${truncate(r.data.flat, 200)}`, ref: r.ref }));
  },

  // long notes as memory documents, written once and then left to be edited
  finish(records, ctx) {
    const out = path.join(ctx.DATA, 'memory', 'keep');
    let n = 0;
    for (const r of records) {
      if (r.data.trashed || r.data.flat.length <= 300) continue;
      const f = path.join(out, `${r.data.file.replace('.json', '')}.md`);
      if (fs.existsSync(f)) continue;
      const day = localStamp(r.time).day;
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(f, ctx.scrub(`${r.data.title ? `# ${r.data.title}\n\n` : `# Keep Note — ${day}\n\n`}*Created: ${day} | Source: ${r.ref.file}*\n\n${r.data.full}\n`));
      n++;
    }
    return n ? `${n} long notes saved to memory/keep/` : null;
  },
};
