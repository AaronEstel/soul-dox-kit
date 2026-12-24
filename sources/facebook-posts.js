// Facebook posts and notes, from the Facebook download (JSON) in _raw/facebook/extracted/:
//   your_facebook_activity/posts/your_posts*.json, posts_on_other_pages*.json   statuses, shares, photos, check-ins
//   your_facebook_activity/other_activity/notes.json                         notes (the export repeats them)
// Posts' photos and videos are attachments. Timeline: a line per post in your_posts…_1.json; a day that already
// cites that file is left alone, since rollups rewrite these lines. Posts on other people's profiles and pages
// (posts_on_other_pages…) come in another shape, the text under label_values' "Message" and no word of whose
// profile it was: each with text gets a "Facebook Post (on someone's profile or a page)" line.

const fs = require('fs');
const path = require('path');
const { manyRoots } = require('../scripts/lib/export-roots');

const root = (ctx) => ctx.exportRoot || path.join(ctx.RAW, 'facebook', 'extracted');
const fb = (ctx) => path.join(root(ctx), 'your_facebook_activity');
const MAIN = 'your_posts__check_ins__photos_and_videos_1.json';
// Facebook writes UTF-8 bytes as latin1 code points
const fixFb = (s) => (s && /[\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s || '');
const always = (s) => (typeof s === 'string' ? Buffer.from(s, 'latin1').toString('utf8') : s);   // what the timeline lines used
const list = (j) => (Array.isArray(j) ? j : Object.values(j).find(Array.isArray) || Object.values(j));

// The timeline line for a post: its type, its first text, and one attachment
function lineOf(p) {
  const first = (p.data || []).find((d) => typeof d.post === 'string' && d.post.trim());
  const text = first ? always(first.post.trim()) : null;
  let att = null;
  for (const a of p.attachments || []) {
    for (const d of a.data || []) {
      att = d.external_context?.url || (d.place?.name && `[check-in: ${always(d.place.name)}]`) || (d.media?.title && `[photo: ${always(d.media.title)}]`) || null;
      if (att) break;
    }
    if (att) break;
  }
  const title = always(p.title || '');
  const type = title.includes('updated his status') ? 'Status' : title.includes('shared a link') ? 'Shared link' : title.includes('check') ? 'Check-in'
    : /photo/i.test(title) ? 'Photo' : /video/i.test(title) ? 'Video' : title.includes('added') || title.includes('changed') ? 'Profile update' : 'Post';
  return { label: `Facebook ${type}`, text: text ? `${text}${att ? ` [${att}]` : ''}` : '', after: !text && att ? ` — ${att}` : '' };
}

// read from the full download and from each scheduled export beside it (scripts/lib/export-roots.js)
module.exports = manyRoots({
  id: 'facebook-posts',
  name: 'Facebook posts',
  describe: 'Facebook → Settings → Download your information (JSON, all time); unzip into _raw/facebook/extracted/',
  folder: 'facebook/extracted/your_facebook_activity',
  family: 'facebook',
  detect: (ctx) => fs.existsSync(path.join(fb(ctx), 'posts')),
  dedupe: 'file',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: 'posts',

  *read(ctx) {
    const postsDir = path.join(fb(ctx), 'posts');
    for (const f of fs.readdirSync(postsDir).filter((f) => /^your_posts.*\.json$|^posts_on_other_pages/.test(f))) {
      for (const [i, p] of list(JSON.parse(fs.readFileSync(path.join(postsDir, f), 'utf8'))).entries()) {
        if (!p.timestamp) continue;
        const extras = [], attachments = [];
        for (const a of p.attachments || []) for (const d of a.data || []) {
          if (d.external_context?.url) extras.push(`link: ${d.external_context.url}`);
          if (d.media?.title) extras.push(`media: ${fixFb(d.media.title)}`);
          if (d.media?.description) extras.push(`caption: ${fixFb(d.media.description)}`);
          if (d.text) extras.push(fixFb(d.text));
          if (d.place?.name) extras.push(`place: ${fixFb(d.place.name)}`);
          if (d.media?.uri && !/stickers_used/.test(d.media.uri)) attachments.push({ type: /\.(mp4|mov)$/i.test(d.media.uri) ? 'video' : 'photo', path: path.join(root(ctx), d.media.uri) });
        }
        const said = fixFb(((p.label_values || []).find((l) => l.label === 'Message') || {}).value || '').trim();   // the other-profiles file
        for (const m of p.media || []) if (m.uri) attachments.push({ type: /\.(mp4|mov)$/i.test(m.uri) ? 'video' : 'photo', path: path.join(root(ctx), m.uri) });
        const text = (p.data || []).map((d) => fixFb(d.post)).filter(Boolean).join(' ') || said;
        yield {
          id: `${f}:${i}`, kind: 'post', time: p.timestamp * 1000,
          thread: `FB ${fixFb(p.title) || 'post'}`, text: `${text}${extras.length ? ` (${extras.join('; ')})` : ''}`, attachments,
          data: f === MAIN ? lineOf(p) : said ? { label: 'Facebook Post', after: " (on someone's profile or a page)", text: said } : null,
          ref: { file: ctx.rel(path.join(postsDir, f)), locator: `post ${i + 1}` },
        };
      }
    }
    // notes: the export repeats each one; keep the longest version
    const nFile = path.join(fb(ctx), 'other_activity', 'notes.json');
    if (fs.existsSync(nFile)) {
      const best = new Map();
      for (const n of list(JSON.parse(fs.readFileSync(nFile, 'utf8')))) {
        const k = `${n.created_timestamp}|${n.title}`;
        if (!best.has(k) || (n.text || '').length > (best.get(k).text || '').length) best.set(k, n);
      }
      for (const [i, n] of [...best.values()].entries()) {
        const text = fixFb(n.text || '').replace(/<br\s*\/?>/g, '\n').replace(/<li>/g, '- ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
        if (text && n.created_timestamp) yield { id: `note:${i}`, kind: 'note', time: n.created_timestamp * 1000, thread: `FB note "${fixFb(n.title)}"`, text: `\n${text}`, ref: { file: ctx.rel(nFile) } };
      }
    }
  },

  lines(records) {
    return records.filter((r) => r.data).map((r) => ({ ...r.data, ref: { file: r.ref.file } }));
  },
}, 'facebook');
