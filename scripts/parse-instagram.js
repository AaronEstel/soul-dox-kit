#!/usr/bin/env node
// Parse Instagram export into daily timeline entries.
// Handles: posts, comments, liked posts, followers, following, message stubs.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');

const BASE = path.join(RAW, 'Instagram/extracted');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = (rel) => `_raw/Instagram/extracted/${rel}`;

function fixEncoding(str) {
  if (typeof str !== 'string') return str;
  try { return Buffer.from(str, 'latin1').toString('utf8'); } catch (e) { return str; }
}

function getDateStr(timestamp) {
  // Accept seconds or milliseconds
  const ts = timestamp > 1e12 ? timestamp / 1000 : timestamp;
  const d = new Date(ts * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

function appendLines(filePath, dateStr, newLines) {
  if (!newLines.length) return 'noop';
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  // Match on the text before the source marker so stubs enriched with a summary still dedupe.
  const toAdd = newLines.map(maskPII).filter(l => !existing.includes(l.split(' — *Source:')[0]));
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

const byDate = {};
function addEntry(timestamp, line) {
  if (!timestamp) return;
  const d = getDateStr(timestamp);
  if (!byDate[d]) byDate[d] = [];
  byDate[d].push(line);
}

// Extract a named value from a label_values array
function lv(labelValues, labelName) {
  const entry = (labelValues || []).find(x => x.label === labelName);
  return entry?.value || null;
}

// Extract owner name from nested likes_and_reactions Owner dict
function extractOwner(labelValues) {
  const ownerBlock = (labelValues || []).find(x => x.title === 'Owner');
  if (!ownerBlock?.dict) return null;
  for (const outer of ownerBlock.dict) {
    const nameEntry = (outer.dict || []).find(x => x.label === 'Name');
    if (nameEntry?.value) return fixEncoding(nameEntry.value);
  }
  return null;
}

// --- Posts (label_values format, Instagram-native) ---
const postsData = JSON.parse(fs.readFileSync(path.join(BASE, 'your_instagram_activity/media/posts.json'), 'utf8'));
for (const item of Object.values(postsData)) {
  const caption = fixEncoding(lv(item.label_values, 'Caption') || '');
  const snippet = caption.length > 200 ? caption.slice(0, 200) + '…' : caption;
  const line = snippet
    ? `- **Instagram Post**: ${snippet} — *Source: ${SRC('your_instagram_activity/media/posts.json')}*`
    : `- **Instagram Post** — *Source: ${SRC('your_instagram_activity/media/posts.json')}*`;
  addEntry(item.timestamp, line);
}

// --- Posts_1 (raw media format, cross-posts from FB) ---
const posts1Data = JSON.parse(fs.readFileSync(path.join(BASE, 'your_instagram_activity/media/posts_1.json'), 'utf8'));
for (const item of Object.values(posts1Data)) {
  const media = item.media || [];
  if (!media.length) continue;
  const ts = item.timestamp || media[0].creation_timestamp;
  const title = fixEncoding(media[0].title || '');
  const isCrossPost = media.some(m => m.cross_post_source?.source_app === 'FB');
  const label = isCrossPost ? 'Instagram Cross-post (from FB)' : 'Instagram Post';
  const line = title
    ? `- **${label}**: ${title} — *Source: ${SRC('your_instagram_activity/media/posts_1.json')}*`
    : `- **${label}** — *Source: ${SRC('your_instagram_activity/media/posts_1.json')}*`;
  addEntry(ts, line);
}

// --- Comments ---
const commentsData = JSON.parse(fs.readFileSync(path.join(BASE, 'your_instagram_activity/comments/post_comments_1.json'), 'utf8'));
for (const item of Object.values(commentsData)) {
  const smd = item.string_map_data || {};
  const text = fixEncoding(smd.Comment?.value || '');
  const owner = fixEncoding(smd['Media Owner']?.value || '');
  const ts = smd.Time?.timestamp;
  if (!ts) continue;
  const snippet = text.length > 200 ? text.slice(0, 200) + '…' : text;
  const context = owner ? ` on ${owner}'s post` : '';
  const line = text
    ? `- **Instagram Comment**${context}: "${snippet}" — *Source: ${SRC('your_instagram_activity/comments/post_comments_1.json')}*`
    : `- **Instagram Comment**${context} — *Source: ${SRC('your_instagram_activity/comments/post_comments_1.json')}*`;
  addEntry(ts, line);
}

// --- Liked posts ---
const likedData = JSON.parse(fs.readFileSync(path.join(BASE, 'your_instagram_activity/likes/liked_posts.json'), 'utf8'));
for (const item of Object.values(likedData)) {
  const owner = extractOwner(item.label_values);
  const context = owner ? ` on ${owner}'s post` : '';
  addEntry(item.timestamp, `- **Instagram Like**${context} — *Source: ${SRC('your_instagram_activity/likes/liked_posts.json')}*`);
}

// --- Liked comments ---
const likedCommentsPath = path.join(BASE, 'your_instagram_activity/likes/liked_comments.json');
if (fs.existsSync(likedCommentsPath)) {
  const lcData = JSON.parse(fs.readFileSync(likedCommentsPath, 'utf8'));
  for (const item of Object.values(lcData)) {
    addEntry(item.timestamp, `- **Instagram Comment Like** — *Source: ${SRC('your_instagram_activity/likes/liked_comments.json')}*`);
  }
}

// --- Followers ---
const followersData = JSON.parse(fs.readFileSync(path.join(BASE, 'connections/followers_and_following/followers_1.json'), 'utf8'));
for (const item of Array.isArray(followersData) ? followersData : Object.values(followersData)) {
  const entry = item.string_list_data?.[0];
  if (!entry?.timestamp) continue;
  const username = fixEncoding(entry.value || item.title || '');
  addEntry(entry.timestamp, `- **Instagram Follower**: ${username} — *Source: ${SRC('connections/followers_and_following/followers_1.json')}*`);
}

// --- Following ---
const followingData = JSON.parse(fs.readFileSync(path.join(BASE, 'connections/followers_and_following/following.json'), 'utf8'));
const followingList = followingData.relationships_following || Object.values(followingData);
for (const item of followingList) {
  const entry = item.string_list_data?.[0];
  if (!entry?.timestamp) continue;
  const username = fixEncoding(item.title || entry.value || '');
  addEntry(entry.timestamp, `- **Instagram Following**: ${username} — *Source: ${SRC('connections/followers_and_following/following.json')}*`);
}

// --- Message stubs ---
const inboxDir = path.join(BASE, 'your_instagram_activity/messages/inbox');
if (fs.existsSync(inboxDir)) {
  for (const threadFolder of fs.readdirSync(inboxDir)) {
    const threadPath = path.join(inboxDir, threadFolder);
    if (!fs.statSync(threadPath).isDirectory()) continue;
    const msgFiles = fs.readdirSync(threadPath).filter(f => f.endsWith('.json')).sort();
    for (const msgFile of msgFiles) {
      const msgPath = path.join(threadPath, msgFile);
      const msgData = JSON.parse(fs.readFileSync(msgPath, 'utf8'));
      const title = fixEncoding(msgData.title || '');
      const participants = (msgData.participants || [])
        .map(p => fixEncoding(p.name || ''))
        .filter(n => n && !config.owner.displayNames.includes(n));
      const threadName = title || participants[0] || threadFolder;
      const relPath = `_raw/Instagram/extracted/your_instagram_activity/messages/inbox/${threadFolder}/${msgFile}`;

      const messagesByDate = {};
      for (const msg of (msgData.messages || [])) {
        if (!msg.timestamp_ms) continue;
        const d = getDateStr(msg.timestamp_ms);
        messagesByDate[d] = true;
      }
      for (const d of Object.keys(messagesByDate)) {
        if (!byDate[d]) byDate[d] = [];
        const stub = `- **Instagram DM: ${threadName}** — *Source: ${relPath}*`;
        if (!byDate[d].includes(stub)) byDate[d].push(stub);
      }
    }
  }
}

let created = 0, updated = 0, skipped = 0;
for (const [dateStr, lines] of Object.entries(byDate).sort()) {
  const result = appendLines(path.join(TIMELINE_DIR, `${dateStr}.md`), dateStr, [...new Set(lines)]);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else if (result === 'skipped') skipped++;
}

console.log(`Done. Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
console.log(`Total dates: ${Object.keys(byDate).length}`);
