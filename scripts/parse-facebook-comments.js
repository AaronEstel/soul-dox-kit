#!/usr/bin/env node
// Parse Facebook comments, reactions, and comment edits into daily timeline entries.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const COMMENTS_DIR = path.join(RAW, 'facebook/extracted/your_facebook_activity/comments_and_reactions');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

const SRC_COMMENTS = '_raw/facebook/extracted/your_facebook_activity/comments_and_reactions/comments.json';
const SRC_REACTIONS = '_raw/facebook/extracted/your_facebook_activity/comments_and_reactions/likes_and_reactions.json';
const SRC_REACTIONS_1 = '_raw/facebook/extracted/your_facebook_activity/comments_and_reactions/likes_and_reactions_1.json';
const SRC_EDITS = '_raw/facebook/extracted/your_facebook_activity/comments_and_reactions/your_comment_edits.json';

function fixEncoding(str) {
  if (typeof str !== 'string') return str;
  try { return Buffer.from(str, 'latin1').toString('utf8'); } catch (e) { return str; }
}

function getDateStr(timestamp) {
  const d = new Date(timestamp * 1000);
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
  const toAdd = newLines.map(maskPII).filter(l => !existing.includes(l));
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

const byDate = {};
function addEntry(timestamp, line) {
  // The export gives a few likes a placeholder timestamp of 1 (1970); anything before 2004 is one of those.
  if (!timestamp || timestamp < 1072915200) return;
  const d = getDateStr(timestamp);
  if (!byDate[d]) byDate[d] = [];
  byDate[d].push(line);
}

// Extract who was commented on from the title string
// e.g. "Jane Doe commented on John Smith's post." → "John Smith"
// "Jane Doe commented on her own post." → "her own post"
function extractTarget(title) {
  const t = fixEncoding(title || '');
  const m = t.match(/commented on (.+?)'s? (post|photo|video|link|status|comment)/i);
  if (m) return m[1] === 'his own' ? null : m[1];
  return null;
}

// --- Comments ---
const commentsData = JSON.parse(fs.readFileSync(path.join(COMMENTS_DIR, 'comments.json'), 'utf8'));
for (const item of commentsData.comments_v2 || []) {
  const text = fixEncoding(item.data?.[0]?.comment?.comment || '');
  const target = extractTarget(item.title);
  const context = target ? ` on ${target}'s post` : '';
  const snippet = text.length > 200 ? text.slice(0, 200) + '…' : text;
  const line = text
    ? `- **Facebook Comment**${context}: "${snippet}" — *Source: ${SRC_COMMENTS}*`
    : `- **Facebook Comment**${context} — *Source: ${SRC_COMMENTS}*`;
  addEntry(item.timestamp, line);
}

// --- Reactions (both files) ---
function parseReactions(filePath, sourceTag) {
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const items = Object.values(data);
  for (const item of items) {
    const lv = item.label_values || [];
    const reaction = fixEncoding(lv.find(x => x.label === 'Reaction')?.value || 'Like');
    const name = fixEncoding(lv.find(x => x.label === 'Name')?.value || '');
    const context = name ? ` on ${name}'s post` : '';
    addEntry(item.timestamp, `- **Facebook Reaction** (${reaction})${context} — *Source: ${sourceTag}*`);
  }
}
parseReactions(path.join(COMMENTS_DIR, 'likes_and_reactions.json'), SRC_REACTIONS);
parseReactions(path.join(COMMENTS_DIR, 'likes_and_reactions_1.json'), SRC_REACTIONS_1);

// --- Comment edits ---
const editsData = JSON.parse(fs.readFileSync(path.join(COMMENTS_DIR, 'your_comment_edits.json'), 'utf8'));
for (const item of Object.values(editsData)) {
  const text = fixEncoding(item.label_values?.find(x => x.label === 'Text')?.value || '');
  if (text) {
    const snippet = text.length > 200 ? text.slice(0, 200) + '…' : text;
    addEntry(item.timestamp, `- **Facebook Comment Edit**: "${snippet}" — *Source: ${SRC_EDITS}*`);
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
