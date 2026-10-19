#!/usr/bin/env node
// Parse TikTok data export into Soul Dox daily timeline entries.
// Input:  _raw/tiktok/extracted/user_data_tiktok.json
// Output: timeline/daily/YYYY-MM-DD.md (appends into ## Events, deduplicates)
//
// Sections parsed:
//   Posts, Comments, DMs, Likes, Watch History, Searches, Following, Reposts
//
// Usage: node scripts/parse-tiktok.js [--dry-run]

const fs   = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT       = DATA;
const INPUT      = path.join(ROOT, '_raw/tiktok/extracted/user_data_tiktok.json');
const ALIASES    = path.join(ROOT, 'meta/aliases.json');
const DAILY_DIR  = path.join(ROOT, 'timeline/daily');
const SOURCE     = '_raw/tiktok/extracted/user_data_tiktok.json';

const DRY_RUN = process.argv.includes('--dry-run');

// --- Alias resolution ---

function buildAliasMap() {
  const data = JSON.parse(fs.readFileSync(ALIASES, 'utf8'));
  const map = new Map();
  for (const entry of Object.values(data)) {
    for (const a of entry.aliases || []) {
      if (a.platform === 'TikTok') map.set(a.name.toLowerCase(), entry.canonical);
    }
  }
  return map;
}

// --- Date helpers ---

const toDate = str => str ? str.slice(0, 10) : null;
const toTime = str => str ? str.slice(11, 16) : null;

// --- Timeline helpers ---

function insertIntoEvents(existing, date, newLines) {
  newLines = newLines.map(maskPII);
  if (!newLines.length) return null;
  const toAdd = newLines.filter(l => !existing.includes(l));
  if (!toAdd.length) return null;

  const block = `- ${toAdd.join('\n- ')}`;

  if (existing.includes('## Events')) {
    // Insert before next ## section or at end of Events block
    return existing.replace(
      /(## Events\n)([\s\S]*?)(\n## |\n# |$)/,
      (_, header, body, tail) => `${header}${body.trimEnd()}\n${block}\n${tail}`
    );
  }
  return existing.trimEnd() + `\n\n## Events\n${block}\n`;
}

function writeDay(date, lines) {
  lines = lines.map(maskPII);
  const filePath = path.join(DAILY_DIR, `${date}.md`);
  if (!lines.length) return 'noop';

  if (!fs.existsSync(filePath)) {
    if (!DRY_RUN) {
      fs.mkdirSync(DAILY_DIR, { recursive: true });
      fs.writeFileSync(filePath, `# ${date}\n\n## Events\n- ${lines.join('\n- ')}\n`);
    }
    return 'created';
  }

  const existing = fs.readFileSync(filePath, 'utf8');
  const updated = insertIntoEvents(existing, date, lines);
  if (!updated) return 'skipped';
  if (!DRY_RUN) fs.writeFileSync(filePath, updated);
  return 'updated';
}

// --- Main ---

function main() {
  if (!fs.existsSync(INPUT)) {
    console.error(`TikTok export not found: ${INPUT}`);
    process.exit(1);
  }

  const data    = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
  const aliases = buildAliasMap();
  const resolve = h => aliases.get((h || '').toLowerCase()) || h;

  const byDate = {}; // date → [line, ...]
  const add = (date, line) => {
    if (!date) return;
    if (!byDate[date]) byDate[date] = [];
    byDate[date].push(line);
  };

  const stats = {};

  // Posts (own videos)
  const posts = data['Post']?.['Posts']?.['VideoList'] || [];
  stats.posts = posts.length;
  for (const p of posts) {
    const t = toTime(p.Date);
    add(toDate(p.Date), `${t} Posted TikTok video — *Source: ${SOURCE}*`);
  }

  // Comments (own words on others' content)
  const comments = data['Comment']?.['Comments']?.['CommentsList'] || [];
  stats.comments = comments.length;
  for (const c of comments) {
    const t = toTime(c.date);
    const text = (c.comment || '').slice(0, 120) + ((c.comment?.length || 0) > 120 ? '…' : '');
    add(toDate(c.date), `${t} TikTok comment: "${text}" — *Source: ${SOURCE}*`);
  }

  // Direct Messages
  const chatHistory = data['Direct Message']?.['Direct Messages']?.['ChatHistory'] || {};
  let dmDays = 0, dmMsgs = 0;
  for (const [threadKey, messages] of Object.entries(chatHistory)) {
    if (!messages?.length) continue;
    const match = threadKey.match(/Chat History with (.+?):/i);
    if (!match) continue;
    const canonical = resolve(match[1]);
    const byDay = {};
    for (const msg of messages) {
      const d = toDate(msg.Date);
      if (d) byDay[d] = (byDay[d] || 0) + 1;
    }
    for (const [d, count] of Object.entries(byDay)) {
      add(d, `TikTok DM with ${canonical} (${count} msg${count > 1 ? 's' : ''}) — *Source: ${SOURCE}*`);
      dmDays++;
    }
    dmMsgs += messages.length;
  }
  stats.dmThreads = Object.keys(chatHistory).length;
  stats.dmMsgs = dmMsgs;
  stats.dmDays = dmDays;

  // Likes (aggregate per day; full history from 2022)
  const likes = data['Likes and Favorites']?.['Like List']?.['ItemFavoriteList'] || [];
  const likeByDay = {};
  for (const l of likes) {
    const d = toDate(l.date);
    if (d) likeByDay[d] = (likeByDay[d] || 0) + 1;
  }
  for (const [d, n] of Object.entries(likeByDay)) {
    add(d, `Liked ${n} TikTok video${n > 1 ? 's' : ''} — *Source: ${SOURCE}*`);
  }
  stats.likes = likes.length;
  stats.likeDays = Object.keys(likeByDay).length;

  // Watch History (aggregate per day; TikTok only exports ~5 months)
  const watches = data['Your Activity']?.['Watch History']?.['VideoList'] || [];
  const watchByDay = {};
  for (const w of watches) {
    const d = toDate(w.Date);
    if (d) watchByDay[d] = (watchByDay[d] || 0) + 1;
  }
  for (const [d, n] of Object.entries(watchByDay)) {
    add(d, `Watched ${n} TikTok video${n > 1 ? 's' : ''} — *Source: ${SOURCE}*`);
  }
  stats.watches = watches.length;
  stats.watchDays = Object.keys(watchByDay).length;

  // Searches (group by day)
  const searches = data['Your Activity']?.['Searches']?.['SearchList'] || [];
  const searchByDay = {};
  for (const s of searches) {
    const d = toDate(s.Date);
    if (d && s.SearchTerm) {
      if (!searchByDay[d]) searchByDay[d] = [];
      searchByDay[d].push(s.SearchTerm);
    }
  }
  for (const [d, terms] of Object.entries(searchByDay)) {
    const list = terms.length <= 4
      ? terms.map(t => `"${t}"`).join(', ')
      : terms.slice(0, 4).map(t => `"${t}"`).join(', ') + ` +${terms.length - 4} more`;
    add(d, `TikTok searches: ${list} — *Source: ${SOURCE}*`);
  }
  stats.searches = searches.length;
  stats.searchDays = Object.keys(searchByDay).length;

  // Following (new follows per day; full history from 2021)
  const following = data['Profile And Settings']?.['Following']?.['Following'] || [];
  const followByDay = {};
  for (const f of following) {
    const d = toDate(f.Date);
    if (!d || !f.UserName) continue;
    if (!followByDay[d]) followByDay[d] = [];
    const canonical = resolve(f.UserName);
    followByDay[d].push(canonical !== f.UserName ? canonical : `@${f.UserName}`);
  }
  for (const [d, users] of Object.entries(followByDay)) {
    const list = users.slice(0, 8).join(', ') + (users.length > 8 ? ` +${users.length - 8} more` : '');
    add(d, `Followed on TikTok: ${list} — *Source: ${SOURCE}*`);
  }
  stats.follows = following.length;
  stats.followDays = Object.keys(followByDay).length;

  // Reposts
  const reposts = data['Your Activity']?.['Reposts']?.['RepostList'] || [];
  const repostByDay = {};
  for (const r of reposts) {
    const d = toDate(r.Date);
    if (d) repostByDay[d] = (repostByDay[d] || 0) + 1;
  }
  for (const [d, n] of Object.entries(repostByDay)) {
    add(d, `Reposted ${n} TikTok video${n > 1 ? 's' : ''} — *Source: ${SOURCE}*`);
  }
  stats.reposts = reposts.length;

  // Write
  let created = 0, updated = 0, skipped = 0;
  for (const [date, lines] of Object.entries(byDate).sort()) {
    const result = writeDay(date, lines);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else if (result === 'skipped') skipped++;
  }

  const dates = Object.keys(byDate).sort();
  console.log(`\nTikTok parse complete${DRY_RUN ? ' (dry run)' : ''}:`);
  console.log(`  Posts:       ${stats.posts}`);
  console.log(`  Comments:    ${stats.comments}`);
  console.log(`  DMs:         ${stats.dmMsgs} msgs across ${stats.dmThreads} threads → ${stats.dmDays} date entries`);
  console.log(`  Likes:       ${stats.likes} → ${stats.likeDays} days (2022–2026)`);
  console.log(`  Watch hist:  ${stats.watches} → ${stats.watchDays} days (Jan 2026+, TikTok limit)`);
  console.log(`  Searches:    ${stats.searches} → ${stats.searchDays} days`);
  console.log(`  Follows:     ${stats.follows} → ${stats.followDays} days (2021–2026)`);
  console.log(`  Reposts:     ${stats.reposts}`);
  console.log(`  Dates:       ${dates[0]} → ${dates[dates.length - 1]}`);
  console.log(`  Files:       ${created} created, ${updated} updated, ${skipped} skipped`);
}

main();
