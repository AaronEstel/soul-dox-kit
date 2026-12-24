// Facebook comments, reactions and comment edits, from the Facebook download (JSON) in _raw/facebook/extracted/
// (your_facebook_activity/comments_and_reactions/). The export has only the owner's side of a comment thread.
// Timeline: a line per comment, reaction and edit; comments also reach source-dump.js and search.

const fs = require('fs');
const path = require('path');
const { manyRoots } = require('../scripts/lib/export-roots');

const dir = (ctx) => path.join(ctx.exportRoot || path.join(ctx.RAW, 'facebook', 'extracted'), 'your_facebook_activity', 'comments_and_reactions');
const fixFb = (s) => (s && /[\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s || '');
const always = (s) => (typeof s === 'string' ? Buffer.from(s, 'latin1').toString('utf8') : s);   // what the timeline lines used
const clip = (s) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);
const EPOCH_PLACEHOLDER = 1072915200;   // a few likes carry a timestamp of 1 (1970); anything before 2004 is one

// "Jane Doe commented on John Smith's post." -> "John Smith"
function target(title) {
  const m = always(title || '').match(/commented on (.+?)'s? (post|photo|video|link|status|comment)/i);
  return m && m[1] !== 'his own' ? m[1] : null;
}

// read from the full download and from each scheduled export beside it (scripts/lib/export-roots.js)
module.exports = manyRoots({
  id: 'facebook-comments',
  name: 'Facebook comments and reactions',
  describe: 'Facebook → Settings → Download your information (JSON, all time); unzip into _raw/facebook/extracted/',
  folder: 'facebook/extracted/your_facebook_activity/comments_and_reactions',
  family: 'facebook',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: { comment: 'posts' },

  *read(ctx) {
    const json = (f) => (fs.existsSync(path.join(dir(ctx), f)) ? JSON.parse(fs.readFileSync(path.join(dir(ctx), f), 'utf8')) : null);
    const ref = (f, i) => ({ file: ctx.rel(path.join(dir(ctx), f)), locator: `item ${i + 1}` });
    const c = json('comments.json');
    for (const [i, item] of (c ? c.comments_v2 || c.comments || [] : []).entries()) {
      if (!item.timestamp) continue;
      const first = always(item.data?.[0]?.comment?.comment || ''), on = target(item.title);
      yield {
        id: `comment:${i}`, kind: 'comment', time: item.timestamp * 1000,
        thread: `FB ${fixFb(item.title) || 'comment'}`, text: (item.data || []).map((d) => fixFb(d.comment?.comment)).filter(Boolean).join(' '),
        data: { label: 'Facebook Comment', after: on ? ` on ${on}'s post` : '', text: first ? `"${clip(first)}"` : '', placeholder: item.timestamp < EPOCH_PLACEHOLDER },
        ref: ref('comments.json', i),
      };
    }
    for (const f of ['likes_and_reactions.json', 'likes_and_reactions_1.json']) {
      for (const [i, item] of Object.values(json(f) || {}).entries()) {
        if (!item.timestamp) continue;
        const lv = item.label_values || [];
        const name = always(lv.find((x) => x.label === 'Name')?.value || '');
        yield {
          id: `${f}:${i}`, kind: 'reaction', time: item.timestamp * 1000,
          data: { label: 'Facebook Reaction', aside: always(lv.find((x) => x.label === 'Reaction')?.value || 'Like'), after: name ? ` on ${name}'s post` : '', placeholder: item.timestamp < EPOCH_PLACEHOLDER },
          ref: ref(f, i),
        };
      }
    }
    for (const [i, item] of Object.values(json('your_comment_edits.json') || {}).entries()) {
      const text = always(item.label_values?.find((x) => x.label === 'Text')?.value || '');
      if (text && item.timestamp) yield { id: `edit:${i}`, kind: 'edit', time: item.timestamp * 1000, text, data: { label: 'Facebook Comment Edit', text: `"${clip(text)}"`, placeholder: item.timestamp < EPOCH_PLACEHOLDER }, ref: ref('your_comment_edits.json', i) };
    }
  },

  lines(records) {
    return records.filter((r) => !r.data.placeholder).map((r) => ({ label: r.data.label, aside: r.data.aside, after: r.data.after, text: r.data.text, ref: { file: r.ref.file } }));
  },
}, 'facebook');
