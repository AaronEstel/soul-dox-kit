#!/usr/bin/env node
// Parse Twitter/X data exports: every archive unzipped under _raw/twitter/ (one folder per account; each
// account's handle comes from its data/account.js).
//
// Tweets:  own tweets + replies (not pure RTs) → full text in timeline
// DMs:     per-conversation-per-day stubs, naming the other person (lib/twitter-names.js)

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const { twitterNames } = require('./lib/twitter-names');
const { redactDeadnames } = require('./redact-deadname');
const path = require('path');
const { DATA } = require('./lib/paths');

// _raw/ is gitignored, so from a worktree look upward for it
const TWITTER_DIR = (() => {
  let dir = DATA;
  for (let i = 0; i < 6 && !fs.existsSync(path.join(dir, '_raw')); i++) dir = path.dirname(dir);
  return path.join(dir, '_raw/twitter');
})();
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

// Entries already in the archive may have been corrected since they were parsed: a person's
// pronouns go in brackets ("[they get]") and summaries get appended. So an entry also counts as
// present when it matches an existing one whose bracketed spans stand in for any short run of text.
// Verbs next to a changed pronoun lose their -s ("she gets" → "[they] get"), so drop word-final s on both sides.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unS = (s) => s.replace(/(\w)(?:es|s)\b/g, '$1');
const bracketPattern = (entry) => new RegExp('^' + entry.split(' — *Source:')[0].split(/\[[^\]\n]*\]/).map(p => esc(unS(p))).join('[^\\n]{0,40}?'));

function appendLines(filePath, dateStr, newLines) {
  if (!newLines.length) return 'noop';
  newLines = newLines.map(l => redactDeadnames(maskPII(l)));
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const corrected = existing.split(/\n(?=- (?:\[[^\]\n]*\] )?\*\*)/).filter(e => /\[[^\]\n]*\]/.test(e)).map(bracketPattern);
  const toAdd = newLines.filter(l => {
    const key = l.split(' — *Source:')[0];
    return !existing.includes(key) && !corrected.some(re => re.test(unS(key)));
  });
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

// Strip JS wrapper: "window.YTD.foo.part0 = [...]" → parse JSON array
function loadJS(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const json = raw.replace(/^window\.[^\s]+ = /, '');
  return JSON.parse(json);
}

// "Thu May 21 19:22:32 +0000 2026" → "2026-05-21"
function tweetDate(createdAt) {
  const d = new Date(createdAt);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

// "2023-10-13T22:25:52.000Z" or "10/13/2023 22:25:52" → "2023-10-13"
function dmDate(createdAt) {
  const d = new Date(createdAt);
  if (isNaN(d)) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

// Strip trailing t.co URLs and trim
function cleanText(text, maxLen = 280) {
  let t = text.replace(/\s*https:\/\/t\.co\/\S+/g, '').trim();
  if (t.length > maxLen) t = t.slice(0, maxLen).replace(/\s+\S*$/, '') + '…';
  return t;
}

// -----------------------------------------------------------------------
// Process one account's tweets
// -----------------------------------------------------------------------
function processTweets(dataDir, handle, byDate) {
  const tweetsFile = path.join(dataDir, 'tweets.js');
  if (!fs.existsSync(tweetsFile)) return 0;

  const entries = loadJS(tweetsFile);
  const src = `_raw/twitter/${path.basename(path.dirname(dataDir))}/ (${handle})`;
  let count = 0;

  for (const entry of entries) {
    const t = entry.tweet;
    if (!t || !t.created_at || !t.full_text) continue;

    // Skip pure retweets
    if (t.full_text.startsWith('RT @')) continue;

    const d = tweetDate(t.created_at);
    const text = cleanText(t.full_text);
    if (!text) continue;

    const replyTo = t.in_reply_to_screen_name;
    const label = replyTo ? `Twitter @${handle} (reply to @${replyTo})` : `Twitter @${handle}`;
    const line = `- **${label}**: ${text} — *Source: ${src}*`;

    if (!byDate[d]) byDate[d] = [];
    byDate[d].push(line);
    count++;
  }
  return count;
}

// -----------------------------------------------------------------------
// Process one account's DMs
// -----------------------------------------------------------------------
function processDMs(dataDir, handle, byDate) {
  const dmFile = path.join(dataDir, 'direct-messages.js');
  if (!fs.existsSync(dmFile)) return 0;

  const conversations = loadJS(dmFile);
  const src = `_raw/twitter/${path.basename(path.dirname(dataDir))}/ (${handle})`;
  const names = twitterNames(dataDir);
  let count = 0;

  for (const entry of conversations) {
    const conv = entry.dmConversation;
    if (!conv || !conv.messages) continue;
    const who = names.labelOf(conv.conversationId);

    // group messages by date
    const msgsByDate = {};
    for (const msg of conv.messages) {
      const mc = msg.messageCreate;
      if (!mc || !mc.createdAt) continue;
      const d = dmDate(mc.createdAt);
      if (!d) continue;
      if (!msgsByDate[d]) msgsByDate[d] = 0;
      msgsByDate[d]++;
    }

    for (const [d, n] of Object.entries(msgsByDate)) {
      const noun = n === 1 ? 'message' : 'messages';
      const line = `- **Twitter DM @${handle}** (with ${who}): ${n} ${noun} — *Source: ${src}*`;
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(line);
      count++;
    }
  }
  return count;
}

// -----------------------------------------------------------------------
// Main
// -----------------------------------------------------------------------
async function main() {
  // Find account dirs and map to handles
  const accounts = [];
  for (const dir of fs.readdirSync(TWITTER_DIR)) {
    const dataDir = path.join(TWITTER_DIR, dir, 'data');
    if (!fs.existsSync(dataDir)) continue;
    const acctFile = path.join(dataDir, 'account.js');
    if (!fs.existsSync(acctFile)) continue;
    const acct = loadJS(acctFile);
    const handle = acct[0]?.account?.username || 'unknown';
    accounts.push({ dir, dataDir, handle });
  }

  console.log(`Found ${accounts.length} account(s): ${accounts.map(a => '@' + a.handle).join(', ')}`);

  const byDate = {};
  let tweetTotal = 0, dmTotal = 0;

  for (const { dataDir, handle } of accounts) {
    const tweets = processTweets(dataDir, handle, byDate);
    const dms = processDMs(dataDir, handle, byDate);
    console.log(`  @${handle}: ${tweets} tweets, ${dms} DM day-entries`);
    tweetTotal += tweets;
    dmTotal += dms;
  }

  let created = 0, updated = 0, skipped = 0;
  for (const [d, lines] of Object.entries(byDate).sort()) {
    const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, [...new Set(lines)]);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
  }

  console.log(`\nTweets: ${tweetTotal}, DM day-entries: ${dmTotal}`);
  console.log(`Dates: ${Object.keys(byDate).length}`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

main().catch(console.error);
