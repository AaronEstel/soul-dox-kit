#!/usr/bin/env node
// Parse Netflix viewing history CSV into daily timeline entries.
// Groups episodes by show per day; movies listed individually.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const NETFLIX_FILE = path.join(RAW, 'netflix/NetflixViewingHistory.csv');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = '_raw/netflix/NetflixViewingHistory.csv';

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

// "5/23/26" → "2026-05-23"  (all dates assumed 20xx)
function parseDate(s) {
  const [m, d, y] = s.trim().split('/').map(Number);
  const year = y < 100 ? 2000 + y : y;
  return `${year}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}

// Extract series name: everything before ": Season", ": Book", ": Series",
// ": Part", ": Episode", ": Volume", ": Chapter", ": Collection"
const SEASON_MARKER = /:\s*(Season|Book|Series|Part|Episode|Volume|Chapter|Collection)\s+\w/i;

function seriesName(title) {
  const m = title.match(SEASON_MARKER);
  if (m) return title.slice(0, m.index).trim();
  // No season marker — if multiple colons, last segment is likely episode title
  const parts = title.split(':');
  if (parts.length >= 3) return parts.slice(0, -1).join(':').trim();
  if (parts.length === 2) return parts[0].trim();
  return title.trim(); // movie
}

// Parse CSV (handles quoted fields)
function parseCSV(content) {
  const rows = [];
  for (const line of content.split('\n').slice(1)) {
    if (!line.trim()) continue;
    const parts = line.match(/("([^"]*)")|([^,]+)/g) || [];
    const title = (parts[0] || '').replace(/^"|"$/g, '').trim();
    const date = (parts[1] || '').replace(/^"|"$/g, '').trim();
    if (title && date) rows.push({ title, date });
  }
  return rows;
}

const rows = parseCSV(fs.readFileSync(NETFLIX_FILE, 'utf8'));
const byDate = {};

for (const { title, date } of rows) {
  const d = parseDate(date);
  if (!byDate[d]) byDate[d] = new Map();
  const series = seriesName(title);
  byDate[d].set(series, (byDate[d].get(series) || 0) + 1);
}

let created = 0, updated = 0, skipped = 0;

for (const [d, shows] of Object.entries(byDate).sort()) {
  const parts = [...shows.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, n]) => n > 1 ? `${name} ×${n}` : name);
  const line = `- **Netflix**: ${parts.join(', ')} — *Source: ${SRC}*`;
  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, [line]);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Entries: ${rows.length} views across ${Object.keys(byDate).length} dates`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
