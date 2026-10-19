#!/usr/bin/env node
// Parse Facebook profile update history into daily timeline entries.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');

const SOURCE_FILE = path.join(RAW, 'facebook/extracted/personal_information/profile_information/profile_update_history.json');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SOURCE_TAG = '_raw/facebook/extracted/personal_information/profile_information/profile_update_history.json';

function fixEncoding(str) {
  if (typeof str !== 'string') return str;
  try { return Buffer.from(str, 'latin1').toString('utf8'); } catch (e) { return str; }
}

function getDateStr(timestamp) {
  const d = new Date(timestamp * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

function stripName(title) {
  // "Jane Doe changed her About Me." → "changed her About Me."
  return config.owner.displayNames.reduce((t, n) => t.startsWith(n) ? t.slice(n.length).replace(/^\s+/, '') : t, title);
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

const data = JSON.parse(fs.readFileSync(SOURCE_FILE, 'utf8'));
const updates = data.profile_updates_v2 || [];

const byDate = {};
for (const update of updates) {
  const d = getDateStr(update.timestamp);
  if (!byDate[d]) byDate[d] = [];
  const title = fixEncoding(update.title || '');
  byDate[d].push(`- **Facebook Profile Update**: ${stripName(title)} — *Source: ${SOURCE_TAG}*`);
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
