#!/usr/bin/env node
// Parse Google Maps exports into daily timeline entries.
// Sources: Maps (your places)/Reviews.json, Maps (your places)/Saved Places.json

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const MAPS_DIR = path.join(RAW, 'google/extracted/Takeout/Maps (your places)');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_BASE = '_raw/google/extracted/Takeout/Maps (your places)';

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

function isoToDate(s) {
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

const byDate = {};
function add(date, line) {
  if (!date) return;
  if (!byDate[date]) byDate[date] = [];
  byDate[date].push(line);
}

let reviewCount = 0, savedCount = 0;

// Reviews
const reviewsFile = path.join(MAPS_DIR, 'Reviews.json');
if (fs.existsSync(reviewsFile)) {
  const data = JSON.parse(fs.readFileSync(reviewsFile, 'utf8'));
  for (const feature of data.features || []) {
    const p = feature.properties;
    const date = isoToDate(p.date);
    const name = p.location?.name || p.location?.address || 'unknown location';
    const stars = p.five_star_rating_published ? ` (${p.five_star_rating_published}★)` : '';
    if (!date) continue;
    add(date, `- **Google Maps**: reviewed "${name}"${stars} — *Source: ${SRC_BASE}/Reviews.json*`);
    reviewCount++;
  }
}

// Saved places
const savedFile = path.join(MAPS_DIR, 'Saved Places.json');
if (fs.existsSync(savedFile)) {
  const data = JSON.parse(fs.readFileSync(savedFile, 'utf8'));
  for (const feature of data.features || []) {
    const p = feature.properties;
    const date = isoToDate(p.date);
    const name = p.location?.name || p.location?.address || 'unknown location';
    if (!date) continue;
    add(date, `- **Google Maps (saved)**: saved "${name}" — *Source: ${SRC_BASE}/Saved Places.json*`);
    savedCount++;
  }
}

let created = 0, updated = 0, skipped = 0;
for (const [date, lines] of Object.entries(byDate).sort()) {
  const result = appendLines(path.join(TIMELINE_DIR, `${date}.md`), date, lines);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Reviews: ${reviewCount}, Saved places: ${savedCount}`);
console.log(`Dates: ${Object.keys(byDate).length}`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
