// Tweets posted since the last Twitter archive, for when a new archive can't be had. Their ids are collected from
// search pages in a logged-in browser (from:<handle> since:<date>, and to:<handle> for replies to the owner) into
// _raw/twitter-scrape/ids-own.txt and ids-to-me.txt, one id per line, and fetch-twitter-context.js fetches each
// from Twitter's public embed endpoint into _raw/twitter-context/tweets.jsonl (the "scraped" tier). No DMs or likes.
// The endpoint cuts long posts short; their full text, copied from each post's page, goes in
// _raw/twitter-scrape/long-text.json ({ id: text }).
// Records: the owner's tweets and replies, and other people's replies to them. Tweets an archive already has are
// left to sources/twitter.js. Timeline: one line per tweet in the archive's format; replies to the owner are
// read in source-dump.js only, like the archive's liked replies.

const fs = require('fs');
const path = require('path');
const { stripMentions, expandTco, cleanText } = require('../scripts/lib/twitter-context');

const MEDIA = { photo: 'photo', video: 'video', animated_gif: 'gif' };
const unescape = (s) => (s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ids of tweets in any archive under _raw/twitter/ (their tweets.js), which twitter.js already writes
function archiveIds(raw) {
  const ids = new Set(), dir = path.join(raw, 'twitter');
  for (const d of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const f = path.join(dir, d, 'data', 'tweets.js');
    if (!fs.existsSync(f)) continue;
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/"id_str"\s*:\s*"(\d+)"/g)) ids.add(m[1]);
  }
  return ids;
}

module.exports = {
  id: 'twitter-scrape',
  name: 'Twitter (since the last archive)',
  describe: 'tweet ids from search pages in _raw/twitter-scrape/ids-*.txt; then node scripts/fetch-twitter-context.js --only=scraped',
  folder: 'twitter-scrape',
  family: 'twitter',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'twitter-scrape')),
  dedupe: 'line',
  dump: { post: 'posts', reply: 'posts' },

  *read(ctx) {
    const dir = path.join(ctx.RAW, 'twitter-scrape'), f = path.join(ctx.RAW, 'twitter-context', 'tweets.jsonl');
    if (!fs.existsSync(f)) return;
    const listed = new Map();   // id -> which list ('own', 'to-me')
    for (const name of fs.readdirSync(dir)) {
      const m = name.match(/^ids-(.+)\.txt$/);
      if (m) for (const id of fs.readFileSync(path.join(dir, name), 'utf8').split(/\s+/)) if (id) listed.set(id, m[1]);
    }
    const long = fs.existsSync(path.join(dir, 'long-text.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'long-text.json'), 'utf8')) : {};
    const archived = archiveIds(ctx.RAW);
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: ctx.config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    // the full text: a long post's from long-text.json, after the reply's leading @mentions
    const fullText = (t) => unescape(long[t.id_str] ? `${t.text.slice(0, t.display_text_range?.[0] || 0)}${long[t.id_str]}` : t.text);
    const shown = (t) => `@${t.user?.screen_name} (${fmt.format(new Date(t.created_at))}): ${stripMentions(expandTco(fullText(t), t)).replace(/\n+/g, ' ')}`;
    const seen = new Set();
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      const id = (l.match(/^\{"id":"(\d+)"/) || [])[1];   // one fetched tweet per line, id first
      if (!listed.has(id) || seen.has(id) || archived.has(id)) continue;
      let t;
      try { t = JSON.parse(l).tweet; } catch { continue; }   // the fetcher may be mid-write
      seen.add(id);
      const mine = listed.get(id) === 'own', handle = t.user?.screen_name || '?';
      const context = [t.parent && `\n    ↳ replying to ${shown(t.parent)}`, t.quoted_tweet && `\n    ↳ quoting ${shown(t.quoted_tweet)}`].filter(Boolean).join('');
      const attachments = (t.mediaDetails || []).map((m) => ({ type: MEDIA[m.type] || 'photo' }));
      let text = expandTco(fullText(t), t);
      if (attachments.length) text = text.replace(/\s*\[media\]\s*/g, ' ').trim();
      const links = (t.entities?.urls || []).map((u) => u.expanded_url).filter((u) => u && !/^https?:\/\/(?:twitter|x)\.com\/\w+\/status\//.test(u));
      const base = { time: Date.parse(t.created_at), attachments, links, ref: { file: `_raw/twitter-scrape/ids-${mine ? 'own' : 'to-me'}.txt`, locator: `tweet ${t.id_str}` } };
      if (mine) {
        const to = t.in_reply_to_screen_name ? ` (reply to @${t.in_reply_to_screen_name})` : '';
        yield { ...base, id: `${handle}:tweet:${t.id_str}`, kind: 'post', thread: `Tweet @${handle}${to}`, text: `${text}${context}`,
          data: { handle, full: fullText(t), replyTo: t.in_reply_to_screen_name || null } };
      } else {
        const name = ctx.aliases.name('Twitter', handle);
        yield { ...base, id: `scrape:reply:${t.id_str}`, kind: 'reply', thread: `Reply to @${t.in_reply_to_screen_name || ctx.config.owner.name} from @${handle}`,
          author: name || `@${handle}`, text: `${stripMentions(text)}${context}`, data: { handle } };
      }
    }
  },

  lines(records) {
    const out = [];
    for (const r of records) {
      if (r.kind !== 'post') continue;
      const text = cleanText(r.data.full);
      if (text) out.push({ label: `Twitter @${r.data.handle}${r.data.replyTo ? ` (reply to @${r.data.replyTo})` : ''}`, text, ref: { file: r.ref.file } });
    }
    return out;
  },
};
