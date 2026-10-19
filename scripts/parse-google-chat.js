#!/usr/bin/env node
// Parse Google Chat exports into daily timeline entries.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');

const CHAT_DIR = path.join(RAW, 'google/extracted/Takeout/Google Chat/Groups');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_BASE = '_raw/google/extracted/Takeout/Google Chat/Groups';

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

// "Monday, April 25, 2016 at 9:01:39 PM UTC" → "2016-04-25"
const MONTHS = {January:1,February:2,March:3,April:4,May:5,June:6,July:7,August:8,September:9,October:10,November:11,December:12};
function parseChatDate(s) {
  const m = s.match(/(\w+)\s+(\d+),\s+(\d{4})/);
  if (!m) return null;
  const mon = MONTHS[m[1]];
  if (!mon) return null;
  return `${m[3]}-${String(mon).padStart(2,'0')}-${String(m[2]).padStart(2,'0')}`;
}

const byDate = {};
let totalMsgs = 0;

for (const groupDir of fs.readdirSync(CHAT_DIR)) {
  const groupPath = path.join(CHAT_DIR, groupDir);
  if (!fs.statSync(groupPath).isDirectory()) continue;

  const infoFile = path.join(groupPath, 'group_info.json');
  const msgsFile = path.join(groupPath, 'messages.json');
  if (!fs.existsSync(msgsFile)) continue;

  // Get participant names (exclude self)
  let participants = [];
  if (fs.existsSync(infoFile)) {
    const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
    const myEmails = config.owner.emails.map(e => e.toLowerCase());
    participants = (info.members || [])
      .filter(m => !myEmails.includes(m.email?.toLowerCase()) && m.user_type === 'Human')
      .map(m => m.name);
  }

  const data = JSON.parse(fs.readFileSync(msgsFile, 'utf8'));
  const messages = data.messages || [];
  if (!messages.length) continue;

  const isDM = groupDir.startsWith('DM ');
  const label = isDM
    ? (participants.length ? `DM with ${participants[0]}` : 'DM')
    : `Space: ${participants.slice(0, 3).join(', ') || groupDir}`;

  // Group by date
  const dateGroups = {};
  for (const msg of messages) {
    const date = parseChatDate(msg.created_date || '');
    if (!date) continue;
    if (!dateGroups[date]) dateGroups[date] = 0;
    dateGroups[date]++;
    totalMsgs++;
  }

  const src = `${SRC_BASE}/${groupDir}/messages.json`;
  for (const [date, count] of Object.entries(dateGroups)) {
    if (!byDate[date]) byDate[date] = [];
    byDate[date].push(`- **Google Chat** (${label}): ${count} message${count > 1 ? 's' : ''} — *Source: ${src}*`);
  }
}

let created = 0, updated = 0, skipped = 0;
for (const [d, lines] of Object.entries(byDate).sort()) {
  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Messages: ${totalMsgs} across ${Object.keys(byDate).length} dates`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
