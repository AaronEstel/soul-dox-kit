#!/usr/bin/env node
// Parse Facebook posts export into daily timeline entries.
// Handles Facebook's encoding bug: UTF-8 strings stored as Latin-1.

const fs = require('fs');
const path = require('path');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');
const { DATA, RAW } = require('./lib/paths');

const POSTS_FILE = path.join(RAW, 'facebook/extracted/your_facebook_activity/posts/your_posts__check_ins__photos_and_videos_1.json');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SOURCE_TAG = '_raw/facebook/extracted/your_facebook_activity/posts/your_posts__check_ins__photos_and_videos_1.json';

function fixEncoding(str) {
  if (typeof str !== 'string') return str;
  try {
    return Buffer.from(str, 'latin1').toString('utf8');
  } catch (e) {
    return str;
  }
}

function extractText(post) {
  if (!post.data) return null;
  for (const d of post.data) {
    if (typeof d.post === 'string' && d.post.trim()) {
      return fixEncoding(d.post.trim());
    }
  }
  return null;
}

function extractAttachment(post) {
  if (!post.attachments) return null;
  for (const att of post.attachments) {
    if (!att.data) continue;
    for (const d of att.data) {
      if (d.external_context?.url) return d.external_context.url;
      if (d.place?.name) return `[check-in: ${fixEncoding(d.place.name)}]`;
      if (d.media?.title) return `[photo: ${fixEncoding(d.media.title)}]`;
    }
  }
  return null;
}

function formatEvent(post) {
  const text = extractText(post);
  const attachment = extractAttachment(post);
  const title = fixEncoding(post.title || '');

  // Determine type label
  let type = 'Post';
  if (title.includes('updated his status')) type = 'Status';
  else if (title.includes('shared a link')) type = 'Shared link';
  else if (title.includes('check')) type = 'Check-in';
  else if (title.includes('photo') || title.includes('Photo')) type = 'Photo';
  else if (title.includes('video') || title.includes('Video')) type = 'Video';
  else if (title.includes('added') || title.includes('changed')) type = 'Profile update';

  let line = `- **Facebook ${type}**`;
  if (text) line += `: ${text}`;
  if (attachment && !text) line += ` — ${attachment}`;
  else if (attachment) line += ` [${attachment}]`;
  line += ` — *Source: ${SOURCE_TAG}*`;
  return line;
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function getDateStr(timestamp) {
  const d = new Date(timestamp * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Load and parse posts
const raw = JSON.parse(fs.readFileSync(POSTS_FILE, 'utf8'));
const posts = Object.values(raw);
posts.sort((a, b) => a.timestamp - b.timestamp);

// Group by date
const byDate = {};
for (const post of posts) {
  const dateStr = getDateStr(post.timestamp);
  if (!byDate[dateStr]) byDate[dateStr] = [];
  byDate[dateStr].push(post);
}

ensureDir(TIMELINE_DIR);

let created = 0, updated = 0, skipped = 0;

for (const [dateStr, dayPosts] of Object.entries(byDate).sort()) {
  const filePath = path.join(TIMELINE_DIR, `${dateStr}.md`);
  const lines = dayPosts.map(formatEvent);

  // Deduplicate identical lines (Facebook exports link posts twice); mask and redact like the other parsers
  const uniqueLines = [...new Set(lines.map(l => redactDeadnames(maskPII(l))))];

  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, 'utf8');
    // The day's posts are already in (and may have been edited since): leave the file alone
    if (existing.includes(SOURCE_TAG)) { skipped++; continue; }
    // Otherwise insert them at the end of ## Events; other sources' lines and any notes stay as they are
    const at = existing.indexOf('## Events');
    let text;
    if (at < 0) text = existing.trimEnd() + `\n\n## Events\n${uniqueLines.join('\n')}\n`;
    else {
      const next = existing.indexOf('\n## ', at + 1);
      const end = next < 0 ? existing.length : next;
      text = existing.slice(0, end).trimEnd() + '\n' + uniqueLines.join('\n') + '\n' + (next < 0 ? '' : '\n' + existing.slice(next + 1));
    }
    fs.writeFileSync(filePath, text);
    updated++;
  } else {
    const content = `# ${dateStr}\n\n## Events\n${uniqueLines.join('\n')}\n`;
    fs.writeFileSync(filePath, content);
    created++;
  }
}

console.log(`Done. Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
console.log(`Total dates: ${Object.keys(byDate).length}`);
