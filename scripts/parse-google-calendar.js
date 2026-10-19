#!/usr/bin/env node
// Parse Google Calendar ICS exports into daily timeline entries.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');

const CAL_DIR = path.join(RAW, 'google/extracted/Takeout/Calendar');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_BASE = '_raw/google/extracted/Takeout/Calendar';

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

// Unfold ICS lines (continuation lines start with space/tab)
function unfold(text) {
  return text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
}

// Parse ICS datetime → "YYYY-MM-DD"
// Handles: 20131202T143000Z, 20131202T143000, 20131117 (date only)
function icsDateToStr(val) {
  const d = val.replace(/[TZ]/g, '').slice(0, 8);
  return `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`;
}

function parseICS(text, calName) {
  const lines = unfold(text).split(/\r?\n/);
  const events = [];
  let cur = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT' && cur) { events.push(cur); cur = null; continue; }
    if (!cur) continue;

    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).split(';')[0].toUpperCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'DTSTART') cur.start = icsDateToStr(val);
    else if (key === 'SUMMARY') cur.summary = val.replace(/\\,/g, ',').replace(/\\n/g, ' ').trim();
    else if (key === 'DESCRIPTION') cur.description = val.replace(/\\,/g, ',').replace(/\\n/g, ' ').trim();
    else if (key === 'LOCATION') cur.location = val.replace(/\\,/g, ',').trim();
    else if (key === 'STATUS') cur.status = val;
    else if (key === 'PARTSTAT') cur.partstat = val;
  }
  return events;
}

const byDate = {};
let total = 0;

for (const file of fs.readdirSync(CAL_DIR).filter(f => f.endsWith('.ics'))) {
  const calName = file.replace('.ics', '');
  const text = fs.readFileSync(path.join(CAL_DIR, file), 'utf8');
  const events = parseICS(text, calName);
  const src = `${SRC_BASE}/${file}`;

  for (const e of events) {
    if (!e.start || !e.summary) continue;
    if (e.status === 'CANCELLED') continue;
    if (e.partstat === 'DECLINED') continue;

    const parts = [`**${e.summary}**`];
    if (e.location) parts.push(`at ${e.location}`);
    if (e.description && e.description.length > 2 && e.description !== e.summary) {
      parts.push(`— ${e.description.slice(0, 120)}${e.description.length > 120 ? '…' : ''}`);
    }
    const calNote = !config.calendar.quietNames.includes(calName) ? ` [${calName}]` : '';
    const line = `- **Google Calendar**${calNote}: ${parts.join(' ')} — *Source: ${src}*`;

    if (!byDate[e.start]) byDate[e.start] = [];
    byDate[e.start].push(line);
    total++;
  }
}

let created = 0, updated = 0, skipped = 0;
for (const [d, lines] of Object.entries(byDate).sort()) {
  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, [...new Set(lines)]);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Events: ${total} across ${Object.keys(byDate).length} dates`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
