#!/usr/bin/env node
// Parse Facebook friends add/removal history into daily timeline entries.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const BASE = path.join(RAW, 'facebook/extracted/connections/friends');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_ADDED = '_raw/facebook/extracted/connections/friends/your_friends.json';
const SRC_REMOVED = '_raw/facebook/extracted/connections/friends/removed_friends.json';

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
  const d = getDateStr(timestamp);
  if (!byDate[d]) byDate[d] = [];
  byDate[d].push(line);
}

// Friends added
const added = JSON.parse(fs.readFileSync(path.join(BASE, 'your_friends.json'), 'utf8'));
for (const entry of added.friends_v2 || []) {
  addEntry(entry.timestamp, `- **Facebook Friend Added**: ${fixEncoding(entry.name)} — *Source: ${SRC_ADDED}*`);
}

// Friends removed
const removed = JSON.parse(fs.readFileSync(path.join(BASE, 'removed_friends.json'), 'utf8'));
for (const entry of removed.deleted_friends_v2 || []) {
  addEntry(entry.timestamp, `- **Facebook Friend Removed**: ${fixEncoding(entry.name)} — *Source: ${SRC_REMOVED}*`);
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
