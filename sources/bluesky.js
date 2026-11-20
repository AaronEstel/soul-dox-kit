// Bluesky: the records scripts/parse-bluesky.js decodes from the account's repository export (_raw/bluesky/repo.car)
// into _raw/bluesky/records.json. Posts and replies reach the dump and search. Timeline: a line per post, reply,
// repost and follow, and a line a day counting likes. Days are the dates the records were written with (UTC).

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'bluesky', 'records.json');
const SRC = '_raw/bluesky/repo.car';
let didCache = null;
const dids = (ctx) => (didCache ||= (() => { try { return JSON.parse(fs.readFileSync(path.join(ctx.RAW, 'bluesky', 'did-cache.json'), 'utf8')); } catch { return {}; } })());

module.exports = {
  id: 'bluesky',
  name: 'Bluesky',
  describe: 'Bluesky → Settings → Account → Export my data; save as _raw/bluesky/repo.car, then node scripts/parse-bluesky.js',
  folder: 'bluesky',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: { post: 'posts' },

  *read(ctx) {
    const KIND = { 'app.bsky.feed.post': 'post', 'app.bsky.feed.repost': 'repost', 'app.bsky.feed.like': 'like', 'app.bsky.graph.follow': 'follow' };
    for (const [i, r] of JSON.parse(fs.readFileSync(file(ctx), 'utf8')).entries()) {
      yield { id: `${i}`, kind: KIND[r.type], day: r.createdAt.slice(0, 10), thread: r.reply ? 'Bluesky reply' : 'Bluesky post', text: r.text || '', data: { reply: Boolean(r.reply), subject: r.subject || '' }, ref: { file: SRC } };
    }
  },

  lines(records, ctx) {
    const out = [];
    for (const r of records.filter((r) => r.kind === 'post')) {
      const text = r.text.replace(/\n+/g, ' ');
      out.push({ label: r.data.reply ? 'Bluesky Reply' : 'Bluesky Post', text: text.length > 300 ? `${text.slice(0, 300)}…` : text, ref: r.ref });
    }
    for (const r of records.filter((r) => r.kind === 'repost')) out.push({ label: 'Bluesky Repost', text: r.data.subject, ref: r.ref });
    // followed accounts by handle, from the DIDs scripts/resolve-bluesky-dids.js looked up (null: the account is gone)
    for (const r of records.filter((r) => r.kind === 'follow')) {
      const handle = dids(ctx)[r.data.subject];
      out.push(handle ? { label: 'Bluesky Follow', text: `@${handle}`, ref: r.ref }
        : { label: 'Bluesky Follow', aside: `DID: ${r.data.subject}${handle === null ? ', account deleted/deactivated' : ''}`, ref: r.ref, seenAs: [r.data.subject] });
    }
    const likes = records.filter((r) => r.kind === 'like').length;
    if (likes) out.push({ label: 'Bluesky Likes', text: `${likes} posts liked`, ref: records[0].ref });
    return out;
  },
};
