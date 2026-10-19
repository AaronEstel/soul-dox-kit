#!/usr/bin/env node
// Parse Facebook event responses and created events into daily timeline entries.
// Uses start_timestamp (event date) for the timeline, not response time.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const EVENTS_DIR = path.join(RAW, 'facebook/extracted/your_facebook_activity/events');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_RESPONSES = '_raw/facebook/extracted/your_facebook_activity/events/your_event_responses.json';
const SRC_CREATED = '_raw/facebook/extracted/your_facebook_activity/events/your_events.json';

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
  if (!timestamp) return;
  const d = getDateStr(timestamp);
  if (!byDate[d]) byDate[d] = [];
  byDate[d].push(line);
}

// Event responses (going / interested / declined)
const respData = JSON.parse(fs.readFileSync(path.join(EVENTS_DIR, 'your_event_responses.json'), 'utf8'));
const responses = respData.event_responses_v2 || {};
const labelMap = { events_joined: 'going', events_interested: 'interested', events_declined: 'declined' };
for (const [key, label] of Object.entries(labelMap)) {
  for (const evt of (responses[key] || [])) {
    const name = fixEncoding(evt.name || '');
    const place = evt.place ? ` @ ${fixEncoding(evt.place.name)}` : '';
    addEntry(evt.start_timestamp, `- **Facebook Event (${label})**: "${name}"${place} — *Source: ${SRC_RESPONSES}*`);
  }
}

// Events the owner created/hosted
const createdData = JSON.parse(fs.readFileSync(path.join(EVENTS_DIR, 'your_events.json'), 'utf8'));
for (const evt of (createdData.your_events_v2 || [])) {
  const name = fixEncoding(evt.name || '');
  const place = evt.place ? ` @ ${fixEncoding(evt.place.name)}` : '';
  addEntry(evt.create_timestamp || evt.start_timestamp,
    `- **Facebook Event Created**: "${name}"${place} — *Source: ${SRC_CREATED}*`);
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
