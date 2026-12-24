// Instagram (Settings → Accounts Center → Your information and permissions → Download your information, JSON),
// unzipped into _raw/Instagram/extracted/. Records: posts (with their photos), comments, likes, follows and DMs.
// Timeline: a line per post, comment, like and follow, and one per DM thread per day.

const fs = require('fs');
const path = require('path');
const { manyRoots } = require('../scripts/lib/export-roots');

const base = (ctx) => ctx.exportRoot || path.join(ctx.RAW, 'Instagram', 'extracted');
// Instagram writes UTF-8 bytes as latin1 code points; text with real Unicode in it is left alone
const fix = (s) => (typeof s === 'string' && /[\u0080-ÿ]/.test(s) && !/[^\u0000-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s);
const lv = (vals, name) => ((vals || []).find((x) => x.label === name) || {}).value || null;
const clip = (s) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);
const secs = (t) => (t > 1e12 ? t : t * 1000);
const mediaOf = (ctx, list) => (list || []).filter((m) => m.uri).map((m) => ({ type: /\.(mp4|mov)$/i.test(m.uri) ? 'video' : 'photo', path: path.join(base(ctx), m.uri) }));
function owner(vals) {
  const block = (vals || []).find((x) => x.title === 'Owner');
  for (const outer of block?.dict || []) { const n = (outer.dict || []).find((x) => x.label === 'Name'); if (n?.value) return fix(n.value); }
  return null;
}

// read from the full download and from each scheduled export beside it (scripts/lib/export-roots.js)
module.exports = manyRoots({
  id: 'instagram',
  name: 'Instagram',
  describe: 'Accounts Center → Your information and permissions → Download your information (JSON); unzip into _raw/Instagram/extracted/',
  folder: 'Instagram/extracted',
  detect: (ctx) => fs.existsSync(base(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: { message: 'thread', post: 'posts', comment: 'posts' },

  *read(ctx) {
    const B = base(ctx);
    const json = (rel) => { const f = path.join(B, rel); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
    const rec = (kind, ms, rel, i, extra) => ({ id: `${rel}:${i}`, kind, time: ms, ref: { file: ctx.rel(path.join(B, rel)) }, ...extra });

    const posts = json('your_instagram_activity/media/posts.json');
    const postTimes = Object.values(posts || {}).map((p) => secs(p.timestamp));
    for (const [i, item] of Object.values(posts || {}).entries()) {
      const caption = fix(lv(item.label_values, 'Caption') || '');
      const media = ((item.label_values || []).find((x) => x.label === 'Media') || {}).media;
      yield rec('post', secs(item.timestamp), 'your_instagram_activity/media/posts.json', i, { thread: 'Instagram post', text: caption, attachments: mediaOf(ctx, media), data: { label: 'Instagram Post', line: clip(caption) } });
    }
    const posts1 = json('your_instagram_activity/media/posts_1.json');
    for (const [i, item] of Object.values(posts1 || {}).entries()) {
      const media = item.media || [];
      if (!media.length) continue;
      const title = fix(media[0].title || '');
      const label = media.some((m) => m.cross_post_source?.source_app === 'FB') ? 'Instagram Cross-post (from FB)' : 'Instagram Post';
      const ms = secs(item.timestamp || media[0].creation_timestamp);
      // posts.json usually lists the same post, a second or so apart: readers show that copy
      yield rec('post', ms, 'your_instagram_activity/media/posts_1.json', i, { shadowed: postTimes.some((t) => Math.abs(t - ms) <= 5000), thread: label === 'Instagram Post' ? 'Instagram post' : 'Instagram cross-post (from Facebook)', text: title, attachments: mediaOf(ctx, media), data: { label, line: title } });
    }
    const comments = json('your_instagram_activity/comments/post_comments_1.json');
    for (const [i, item] of Object.values(comments || {}).entries()) {
      const smd = item.string_map_data || {};
      if (!smd.Time?.timestamp) continue;
      const text = fix(smd.Comment?.value || ''), on = fix(smd['Media Owner']?.value || '');
      yield rec('comment', secs(smd.Time.timestamp), 'your_instagram_activity/comments/post_comments_1.json', i, { thread: `Instagram comment${on ? ` on ${on}'s post` : ''}`, text, data: { label: 'Instagram Comment', aside: on ? ` on ${on}'s post` : '', line: text ? `"${clip(text)}"` : '' } });
    }
    const liked = json('your_instagram_activity/likes/liked_posts.json');
    for (const [i, item] of Object.values(liked || {}).entries()) {
      const on = owner(item.label_values);
      if (item.timestamp) yield rec('like', secs(item.timestamp), 'your_instagram_activity/likes/liked_posts.json', i, { data: { label: 'Instagram Like', aside: on ? ` on ${on}'s post` : '' } });
    }
    const likedComments = json('your_instagram_activity/likes/liked_comments.json');
    for (const [i, item] of Object.values(likedComments || {}).entries()) {
      if (item.timestamp) yield rec('like', secs(item.timestamp), 'your_instagram_activity/likes/liked_comments.json', i, { data: { label: 'Instagram Comment Like' } });
    }
    const followers = json('connections/followers_and_following/followers_1.json');
    for (const [i, item] of (Array.isArray(followers) ? followers : Object.values(followers || {})).entries()) {
      const e = item.string_list_data?.[0];
      if (e?.timestamp) yield rec('follow', secs(e.timestamp), 'connections/followers_and_following/followers_1.json', i, { data: { label: 'Instagram Follower', line: fix(e.value || item.title || '') } });
    }
    const following = json('connections/followers_and_following/following.json');
    for (const [i, item] of (following ? following.relationships_following || Object.values(following) : []).entries()) {
      const e = item.string_list_data?.[0];
      if (e?.timestamp) yield rec('follow', secs(e.timestamp), 'connections/followers_and_following/following.json', i, { data: { label: 'Instagram Following', line: fix(item.title || e.value || '') } });
    }

    // DMs: one thread per inbox folder; the timeline names it by each file's title, as Instagram does
    // message_requests/ (messages from people the owner didn't follow, never accepted) are read the same way
    const self = ctx.config.owner.displayNames || [];
    for (const [box, kindOf] of [['inbox', 'Instagram DM'], ['message_requests', 'Instagram message request']]) {
    const inbox = path.join(B, 'your_instagram_activity', 'messages', box);
    for (const t of fs.existsSync(inbox) ? fs.readdirSync(inbox) : []) {
      const dir = path.join(inbox, t);
      if (!fs.statSync(dir).isDirectory()) continue;
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ f, j: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }));
      const shown = files.filter(({ f }) => /^message_\d+\.json$/.test(f)).map(({ j }) => fix(j.title)).filter(Boolean).at(-1) || t;
      for (const { f, j } of files) {
        const others = (j.participants || []).map((p) => fix(p.name || '')).filter((n) => n && !self.includes(n));
        const label = `${kindOf}: ${fix(j.title || '') || others[0] || t}`;
        for (const [i, m] of (j.messages || []).entries()) {
          if (!m.timestamp_ms) continue;
          // a reel or post sent in the chat: whose it was and its caption, which is all the export says of it
          const caption = fix(m.share?.share_text || '').replace(/\s+/g, ' ').trim(), owner = fix(m.share?.original_content_owner || '');
          const shared = caption || owner ? `[shared${owner ? ` a post by ${owner}` : ''}${caption ? `: "${caption.length > 300 ? `${caption.slice(0, 300).replace(/\s+\S*$/, '')}…` : caption}"` : ''}]` : '';
          const reacts = (m.reactions || []).map((r) => `${fix(r.reaction)} ${fix(r.actor || '').split(' ')[0]}`.trim());
          yield {
            id: `${box === 'inbox' ? 'dm' : 'request'}:${t}/${f}:${i}`, kind: 'message', time: m.timestamp_ms,
            thread: `${kindOf}: ${shown} (${t})`, author: fix(m.sender_name), text: [fix(m.content || ''), shared, reacts.length ? `(${reacts.join(', ')})` : ''].filter(Boolean).join(' '),
            attachments: [...mediaOf(ctx, m.photos), ...mediaOf(ctx, m.videos).map((a) => ({ ...a, type: 'video' })), ...mediaOf(ctx, m.audio_files).map((a) => ({ ...a, type: 'voice' }))],
            links: m.share?.link ? [m.share.link] : [],
            data: { label, dm: true },
            ref: { file: ctx.rel(path.join(dir, f)), locator: `message ${i + 1}` },
          };
        }
      }
    }
    }
  },

  lines(records) {
    const out = [];
    const dms = new Set();
    for (const r of records) {
      if (r.data.dm) {
        if (dms.has(r.data.label)) continue;
        dms.add(r.data.label);
        out.push({ label: r.data.label, ref: r.ref });
      } else {
        out.push({ label: r.data.label, after: r.data.aside || '', text: r.data.line || '', ref: { file: r.ref.file } });
      }
    }
    return out;
  },
}, 'instagram');
