#!/usr/bin/env node
// Fetch the tweets around the owner's own, which the Twitter export leaves out: the ones they replied
// to or quoted, and the ones he liked (about 14k of his likes are other people's replies to him;
// the export has their text but not who wrote them or what they answered).
//
// Uses Twitter's public embed endpoint, logged out and slowly, so the owner's account is never
// involved. Resumable: already-fetched ids are skipped. Output in _raw/twitter-context/:
//   tweets.jsonl   one fetched tweet per line: { id, why, at, via?, tweet }
//   missing.jsonl  deleted, protected or suspended: { id, why, at, status, reason }
//
// Work goes in priority order (--only picks tiers):
//   scraped  tweets listed in _raw/twitter-scrape/ids-*.txt, one id per line: ones posted since the last
//            archive, collected from search pages when no new archive comes (sources/twitter-scrape.js)
//   known    tweets he replied to or quoted by people in meta/aliases.json
//   to-me    liked tweets that reply to or mention him
//   parents  everything else he replied to or quoted
//   likes    every other like
//
// Usage: node scripts/fetch-twitter-context.js [--only=known,to-me] [--limit=N] [--delay=2000]
// Retweets aren't covered: the export doesn't record the original tweet's id.

const fs = require('fs');
const path = require('path');
const { aliasNames } = require('./lib/twitter-names');
const { DATA } = require('./lib/paths');

// _raw/ is gitignored, so from a worktree look upward for it
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const RAW = findRaw();
const OUT = path.join(RAW, 'twitter-context');
const TWEETS = path.join(OUT, 'tweets.jsonl');
const MISSING = path.join(OUT, 'missing.jsonl');

const arg = (name, def) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : def; };
const ONLY = arg('only', 'scraped,known,to-me,parents,likes').split(',');
const LIMIT = Number(arg('limit', Infinity));
const DELAY = Number(arg('delay', 2000));

const loadJS = (f) => { const s = fs.readFileSync(f, 'utf8'); return JSON.parse(s.slice(s.indexOf('['))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Windows sometimes fails a write with UNKNOWN; retry a few times
function append(file, obj) {
  for (let i = 0; ; i++) {
    try { return fs.appendFileSync(file, JSON.stringify(obj) + '\n'); } catch (e) { if (i >= 4) throw e; }
  }
}
const readIds = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);

// ── build the queue from every account in the export ──
function buildQueue() {
  const known = new Set(Object.keys(aliasNames(path.join(DATA, 'meta/aliases.json'))));
  const tiers = { scraped: new Map(), known: new Map(), 'to-me': new Map(), parents: new Map(), likes: new Map() };
  const scrapeDir = path.join(RAW, 'twitter-scrape');
  for (const f of fs.existsSync(scrapeDir) ? fs.readdirSync(scrapeDir) : []) {
    const m = f.match(/^ids-(.+)\.txt$/);
    if (!m) continue;
    for (const id of fs.readFileSync(path.join(scrapeDir, f), 'utf8').split(/\s+/)) if (/^\d+$/.test(id)) tiers.scraped.set(id, `scraped (${m[1]})`);
  }
  const own = new Set();
  const twDir = path.join(RAW, 'twitter');
  const accounts = [];
  for (const d of fs.readdirSync(twDir)) {
    const data = path.join(twDir, d, 'data');
    if (!fs.existsSync(path.join(data, 'account.js'))) continue;
    const acct = loadJS(path.join(data, 'account.js'))[0].account;
    const tweets = fs.existsSync(path.join(data, 'tweets.js')) ? loadJS(path.join(data, 'tweets.js')).map((x) => x.tweet) : [];
    for (const t of tweets) own.add(t.id_str);
    accounts.push({ data, acct, tweets });
  }
  const add = (tier, id, why) => { if (!own.has(id) && !tiers[tier].has(id)) tiers[tier].set(id, why); };
  for (const { data, acct, tweets } of accounts) {
    for (const t of tweets) {
      if (t.in_reply_to_status_id_str && t.in_reply_to_user_id_str !== acct.accountId) {
        const who = (t.in_reply_to_screen_name || '').toLowerCase();
        add(known.has(who) ? 'known' : 'parents', t.in_reply_to_status_id_str, `replied to by @${acct.username}`);
      }
      for (const u of t.entities?.urls || []) {
        const m = (u.expanded_url || '').match(/(?:twitter|x)\.com\/(\w+)\/status\/(\d+)/);
        if (m) add(known.has(m[1].toLowerCase()) ? 'known' : 'parents', m[2], `quoted by @${acct.username}`);
      }
    }
    const likeFile = path.join(data, 'like.js');
    if (!fs.existsSync(likeFile)) continue;
    const me = new RegExp(`@${acct.username}\\b`, 'i');
    for (const { like: l } of loadJS(likeFile)) {
      if (!l.tweetId) continue;
      add(me.test(l.fullText || '') ? 'to-me' : 'likes', l.tweetId, `liked by @${acct.username}`);
    }
  }
  const done = new Set([...readIds(TWEETS), ...readIds(MISSING)]);
  const queue = [];
  for (const tier of ['scraped', 'known', 'to-me', 'parents', 'likes']) {
    if (!ONLY.includes(tier)) continue;
    for (const [id, why] of tiers[tier]) if (!done.has(id)) queue.push({ id, why, tier });
    // later tiers may repeat an id from an earlier one
    for (const t of Object.values(tiers)) if (t !== tiers[tier]) for (const id of tiers[tier].keys()) t.delete(id);
  }
  const sizes = Object.fromEntries(Object.entries(tiers).map(([k, v]) => [k, v.size]));
  return { queue, sizes, done: done.size };
}

// ── fetch ──
const token = (id) => ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
async function fetchTweet(id) {
  for (let attempt = 0, wait = 60e3; ; attempt++) {
    let r;
    try {
      r = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${token(id)}&lang=en`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    } catch (e) {
      if (attempt >= 5) return { status: 0, reason: e.message };
      await sleep(wait); wait = Math.min(wait * 2, 15 * 60e3); continue;
    }
    if (r.status === 429 || r.status >= 500) {
      console.log(`  ${r.status}; waiting ${Math.round(wait / 1000)}s`);
      await sleep(wait); wait = Math.min(wait * 2, 15 * 60e3); continue;
    }
    const body = await r.text();
    if (r.status !== 200) return { status: r.status, reason: body.slice(0, 120) || 'empty' };
    try { return { status: 200, json: JSON.parse(body) }; } catch { return { status: 200, reason: 'unparseable' }; }
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { queue, sizes, done } = buildQueue();
  console.log(`tiers: ${JSON.stringify(sizes)}; already done ${done}; to fetch ${Math.min(queue.length, LIMIT)} (${ONLY.join(',')})`);
  const pending = new Map(queue.map((q) => [q.id, q]));
  let n = 0, got = 0, gone = 0, embedded = 0;
  for (const q of queue) {
    if (n >= LIMIT) break;
    if (!pending.has(q.id)) continue; // arrived embedded in an earlier response
    pending.delete(q.id);
    n++;
    const r = await fetchTweet(q.id);
    const at = new Date().toISOString();
    if (r.json && r.json.__typename === 'Tweet') {
      append(TWEETS, { id: q.id, why: q.why, at, tweet: r.json });
      got++;
      // a reply arrives with its parent, a quote with the quoted tweet: keep any we were going to fetch
      for (const sub of [r.json.parent, r.json.quoted_tweet]) {
        if (sub?.id_str && pending.has(sub.id_str)) {
          append(TWEETS, { id: sub.id_str, why: pending.get(sub.id_str).why, at, via: q.id, tweet: sub });
          pending.delete(sub.id_str);
          embedded++;
        }
      }
    } else {
      append(MISSING, { id: q.id, why: q.why, at, status: r.status, reason: r.json?.__typename || r.reason });
      gone++;
    }
    if (n % 100 === 0) console.log(`${at} ${q.tier}: ${n} fetched (${got} ok, ${gone} missing, ${embedded} embedded), ${pending.size} left`);
    await sleep(DELAY + Math.random() * 1000);
  }
  console.log(`done: ${n} fetched (${got} ok, ${gone} missing, ${embedded} embedded), ${pending.size} left`);
}

main().catch((e) => { console.error(e); process.exit(1); });
