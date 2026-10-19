#!/usr/bin/env node
// Analyze Twitter exports to surface long-time mutuals and frequent contacts.
// Counts: replies-to, DM messages, and date range of interactions per handle.
// Output: ranked list to stdout for manual review.

const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const { DATA, RAW } = require('./lib/paths');

const TWITTER_DIR = path.join(RAW, 'twitter');
const ALIASES_PATH = path.join(DATA, 'meta/aliases.json');

function loadJS(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw.replace(/^window\.[^=]+=\s*/, '').trimEnd().replace(/;$/, ''));
}

const aliases = JSON.parse(fs.readFileSync(ALIASES_PATH, 'utf8'));
const knownHandles = new Set();
for (const entry of Object.values(aliases)) {
  for (const a of (entry.aliases || [])) {
    if (a.platform === 'Twitter') knownHandles.add(a.name.toLowerCase());
  }
}

// Per-handle stats: { replies, dmMessages, firstSeen, lastSeen }
const stats = {};

function touch(handle, date) {
  if (!handle) return;
  const h = handle.toLowerCase();
  if (!stats[h]) stats[h] = { replies: 0, dmMessages: 0, firstSeen: date, lastSeen: date };
  if (date < stats[h].firstSeen) stats[h].firstSeen = date;
  if (date > stats[h].lastSeen) stats[h].lastSeen = date;
}

// ── Tweets (replies) ──────────────────────────────────────────────────────────
for (const dir of fs.readdirSync(TWITTER_DIR)) {
  const dataDir = path.join(TWITTER_DIR, dir, 'data');
  const tweetsFile = path.join(dataDir, 'tweets.js');
  if (!fs.existsSync(tweetsFile)) continue;

  const entries = loadJS(tweetsFile);
  for (const entry of entries) {
    const t = entry.tweet || entry;
    const replyTo = t.in_reply_to_screen_name;
    if (!replyTo) continue;
    const date = t.created_at ? new Date(t.created_at).toISOString().slice(0, 10) : null;
    if (!date) continue;
    const h = replyTo.toLowerCase();
    touch(h, date);
    stats[h].replies++;
  }
}

// ── DMs ───────────────────────────────────────────────────────────────────────
// Own user IDs to exclude self from participant counts
const ownUserIds = new Set();
for (const dir of fs.readdirSync(TWITTER_DIR)) {
  const acctFile = path.join(TWITTER_DIR, dir, 'data', 'account.js');
  if (!fs.existsSync(acctFile)) continue;
  const acct = loadJS(acctFile);
  const uid = (acct[0]?.account || acct[0])?.accountId;
  if (uid) ownUserIds.add(uid);
}

for (const dir of fs.readdirSync(TWITTER_DIR)) {
  const dataDir = path.join(TWITTER_DIR, dir, 'data');
  const dmFile = path.join(dataDir, 'direct-messages.js');
  if (!fs.existsSync(dmFile)) continue;

  const conversations = loadJS(dmFile);
  for (const conv of conversations) {
    const messages = conv.dmConversation?.messages || [];
    // Get participant handles from message senders (only non-self)
    const participantHandles = {};
    for (const msg of messages) {
      const m = msg.messageCreate;
      if (!m) continue;
      if (ownUserIds.has(m.senderId)) continue;
      const date = m.createdAt ? m.createdAt.slice(0, 10) : null;
      // We only have sender IDs in DMs, not handles — track by conv ID
      const convId = conv.dmConversation.conversationId;
      if (!participantHandles[convId]) participantHandles[convId] = { count: 0, dates: [] };
      participantHandles[convId].count++;
      if (date) participantHandles[convId].dates.push(date);
    }
    // We can't resolve IDs to handles without the API, so track by conv ID
    for (const [convId, { count, dates }] of Object.entries(participantHandles)) {
      if (!stats[`__dm_${convId}`]) stats[`__dm_${convId}`] = { replies: 0, dmMessages: 0, firstSeen: dates[0] || '', lastSeen: dates[dates.length-1] || '' };
      stats[`__dm_${convId}`].dmMessages += count;
      const sorted = [...dates].sort();
      if (sorted[0] < stats[`__dm_${convId}`].firstSeen) stats[`__dm_${convId}`].firstSeen = sorted[0];
      if (sorted[sorted.length-1] > stats[`__dm_${convId}`].lastSeen) stats[`__dm_${convId}`].lastSeen = sorted[sorted.length-1];
    }
  }
}

// ── Output ────────────────────────────────────────────────────────────────────
// Filter out self, bots, and low-signal handles
const OWN_HANDLES = new Set([...(config.owner.handles.twitter || []), ...(config.owner.handles.twitterAlts || [])].map(h => h.toLowerCase()));
const SKIP_PREFIXES = ['twitter', 'x_', 'support', 'twitterapi'];

const MENTION_RE = /@(\w+)/g;

// Also scan tweet text for @mentions (not just reply-to)
for (const dir of fs.readdirSync(TWITTER_DIR)) {
  const tweetsFile = path.join(TWITTER_DIR, dir, 'data', 'tweets.js');
  if (!fs.existsSync(tweetsFile)) continue;
  const entries = loadJS(tweetsFile);
  for (const entry of entries) {
    const t = entry.tweet || entry;
    const text = t.full_text || t.text || '';
    const date = t.created_at ? new Date(t.created_at).toISOString().slice(0, 10) : null;
    let m;
    while ((m = MENTION_RE.exec(text)) !== null) {
      const h = m[1].toLowerCase();
      if (OWN_HANDLES.has(h)) continue;
      touch(h, date);
      // Don't increment replies here — just ensure they appear in stats
    }
  }
}

const results = Object.entries(stats)
  .filter(([h]) => !h.startsWith('__dm_'))
  .filter(([h]) => !OWN_HANDLES.has(h))
  .filter(([h]) => !SKIP_PREFIXES.some(p => h.startsWith(p)))
  .filter(([, s]) => s.replies >= 2 || s.dmMessages > 0)
  .sort((a, b) => (b[1].replies + b[1].dmMessages * 2) - (a[1].replies + a[1].dmMessages * 2));

console.log('Twitter Mutuals & Frequent Contacts');
console.log('=====================================');
console.log('handle | replies | first seen | last seen | already in aliases?');
console.log('');

for (const [handle, s] of results) {
  const inAliases = knownHandles.has(handle) ? '✓' : '';
  const span = s.firstSeen && s.lastSeen && s.firstSeen !== s.lastSeen
    ? `${s.firstSeen.slice(0,7)} → ${s.lastSeen.slice(0,7)}`
    : (s.firstSeen?.slice(0,7) || '?');
  console.log(`@${handle.padEnd(25)} ${String(s.replies).padStart(5)} replies  ${span.padEnd(20)} ${inAliases}`);
}

console.log(`\n${results.length} handles with 2+ replies`);

// DM conversations we couldn't resolve
const dmConvs = Object.entries(stats).filter(([h]) => h.startsWith('__dm_'));
if (dmConvs.length) {
  console.log(`\nDM conversations (IDs only — handles not in export):`);
  for (const [id, s] of dmConvs.sort((a,b) => b[1].dmMessages - a[1].dmMessages).slice(0, 10)) {
    console.log(`  ${id.replace('__dm_', '')} — ${s.dmMessages} msgs  ${s.firstSeen?.slice(0,7)} → ${s.lastSeen?.slice(0,7)}`);
  }
}
