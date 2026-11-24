// The Grok app's own export (accounts.x.ai → Download your data, separate from the X archive's Grok chats),
// unzipped into _raw/Grok/extracted/ (ttl/30d/export_data/<uuid>/prod-grok-backend.json). Records: conversations
// and Imagine posts. Timeline: a line per conversation, with its opening question; a line a day for Imagine, with
// how many images and videos were made and the first few prompts (a post made from an earlier one has none).

const fs = require('fs');
const path = require('path');

const base = (ctx) => path.join(ctx.RAW, 'Grok', 'extracted', 'ttl', '30d', 'export_data');
const truncate = (t, max = 160) => (!t || t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')}…`);
// "01/17/2026 19:57:47" or ISO -> the date as written
const dateOf = (ts) => { if (!ts) return null; if (ts.includes('/')) { const [m, d, y] = ts.split(' ')[0].split('/'); return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`; } return ts.slice(0, 10); };
const message = (r) => { const m = r.response?.message; return !m ? null : typeof m === 'string' ? m : m.text || null; };

module.exports = {
  id: 'grok-app',
  name: 'Grok app',
  describe: 'accounts.x.ai → Download your data; unzip into _raw/Grok/extracted/',
  folder: 'Grok/extracted',
  detect: (ctx) => fs.existsSync(base(ctx)),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    const uuid = fs.readdirSync(base(ctx)).find((d) => fs.statSync(path.join(base(ctx), d)).isDirectory());
    if (!uuid) return;
    const file = path.join(base(ctx), uuid, 'prod-grok-backend.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const src = `${ctx.rel(base(ctx))}/${uuid}/prod-grok-backend.json`;
    for (const e of data.conversations || []) {
      const c = e.conversation, day = dateOf(c.create_time);
      if (!day) continue;
      const first = (e.responses || []).find((r) => r.response?.sender === 'human');
      const images = (e.responses || []).reduce((n, r) => n + ((message(r) || '').match(/generated_image_card/g) || []).length, 0);
      yield { id: `conv:${c.id}`, kind: 'conversation', day, text: c.title || 'Untitled', data: { topic: truncate((first && message(first)) || c.title || 'Untitled', 120), images }, ref: { file: `${src} \`${c.id}\`` } };
    }
    for (const [i, p] of (data.media_posts || []).entries()) {
      const time = Date.parse(p.create_time);
      if (!time) continue;
      yield { id: `imagine:${p.id || i}`, kind: 'imagine', time, text: p.original_prompt || p.prompt || '', data: { video: p.media_type === 'video' }, ref: { file: src } };
    }
  },

  lines(records) {
    const out = records.filter((r) => r.kind === 'conversation').map((r) => ({ label: 'Grok', after: ' (app)', text: `"${truncate(r.text, 80)}"${r.data.images ? ` — generated ${r.data.images} image(s)` : ''} — "${r.data.topic}"`, ref: r.ref }));
    const im = records.filter((r) => r.kind === 'imagine');
    if (im.length) {
      const count = (n, word) => (n ? [`${n} ${word}${n === 1 ? '' : 's'}`] : []);
      const videos = im.filter((r) => r.data?.video).length;
      const prompts = [...new Set(im.map((r) => (r.text || '').replace(/\s+/g, ' ').trim()).filter(Boolean))];
      const shown = prompts.slice(0, 3).map((p) => `"${truncate(p, 140)}"`).join('; ');
      const more = prompts.length > 3 ? ` (and ${prompts.length - 3} more prompts)` : '';
      out.push({ label: 'Grok Imagine', text: `generated ${[...count(im.length - videos, 'image'), ...count(videos, 'video')].join(' and ')}${shown ? `: ${shown}${more}` : ''}`, ref: im[0].ref });
    }
    return out;
  },
};
