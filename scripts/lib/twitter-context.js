// Read what fetch-twitter-context.js saved: the tweets the owner replied to or quoted, and the
// ones he liked. Each comes back trimmed to { id, user, name, at, text, replyTo, quoted }.

const fs = require('fs');
const path = require('path');

// A tweet id encodes its creation time (ids from Nov 2010 on).
const idTime = (id) => { try { return Number(BigInt(id) >> 22n) + 1288834974657; } catch { return NaN; } };

const slim = (t) => ({
  id: t.id_str,
  user: t.user?.screen_name || null,
  name: t.user?.name || null,
  at: Date.parse(t.created_at) || idTime(t.id_str),
  text: t.text || '',
  replyTo: t.in_reply_to_screen_name || null,
  quoted: t.quoted_tweet ? { user: t.quoted_tweet.user?.screen_name || null, text: t.quoted_tweet.text || '' } : null,
});

// rawDir: the _raw folder. Returns { byId: Map(id -> slim tweet), missing: Set(id) }.
function loadTwitterContext(rawDir) {
  const dir = path.join(rawDir, 'twitter-context');
  const byId = new Map();
  const missing = new Set();
  const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n') : []);
  for (const l of lines(path.join(dir, 'tweets.jsonl'))) {
    if (!l) continue;
    try { const j = JSON.parse(l); byId.set(j.id, slim(j.tweet)); } catch {} // the fetcher may be mid-write
  }
  for (const l of lines(path.join(dir, 'missing.jsonl'))) {
    if (!l) continue;
    try { missing.add(JSON.parse(l).id); } catch {}
  }
  return { byId, missing };
}

// Tweet ids an archive tweet points at: the one it replies to and any it quotes or links.
function pointsAt(t, accountId) {
  const reply = t.in_reply_to_status_id_str && t.in_reply_to_user_id_str !== accountId ? t.in_reply_to_status_id_str : null;
  const quotes = [];
  for (const u of t.entities?.urls || []) {
    const m = (u.expanded_url || '').match(/(?:twitter|x)\.com\/\w+\/status\/(\d+)/);
    if (m) quotes.push(m[1]);
  }
  return { reply, quotes };
}

// Liked tweets that reply to or mention `handle`, dated by their ids: [{ id, at, text, user }].
// The like itself isn't dated in the export; most likes come soon after the tweet.
function likedMentions(dataDir, handle, ctx) {
  const f = path.join(dataDir, 'like.js');
  if (!fs.existsSync(f)) return [];
  const s = fs.readFileSync(f, 'utf8');
  const me = new RegExp(`@${handle}\\b`, 'i');
  const out = [];
  for (const { like: l } of JSON.parse(s.slice(s.indexOf('[')))) {
    if (!l.tweetId || !me.test(l.fullText || '')) continue;
    const c = ctx.byId.get(l.tweetId);
    out.push({ id: l.tweetId, at: c?.at || idTime(l.tweetId), text: c?.text || l.fullText, user: c?.user || null, gone: ctx.missing.has(l.tweetId) });
  }
  return out;
}

// "@a @b actual text" -> "actual text"
const stripMentions = (text) => text.replace(/^(?:@\w+\s+)+/, '');

// t.co short links -> where they point (a tweet lists them); attached photos and videos -> [media]
function expandTco(text, t) {
  let out = text || '';
  for (const u of t.entities?.urls || []) if (u.url && u.expanded_url) out = out.split(u.url).join(u.expanded_url);
  for (const m of [...(t.entities?.media || []), ...(t.extended_entities?.media || [])]) if (m.url) out = out.split(m.url).join('[media]');
  return out.replace(/(\[media\]\s*)+/g, '[media] ').trim();
}

// The timeline's version of a tweet: no t.co links, at most 280 characters
function cleanText(text, maxLen = 280) {
  let t = text.replace(/\s*https:\/\/t\.co\/\S+/g, '').trim();
  if (t.length > maxLen) t = t.slice(0, maxLen).replace(/\s+\S*$/, '') + '…';
  return t;
}

module.exports = { loadTwitterContext, pointsAt, likedMentions, stripMentions, idTime, expandTco, cleanText };
