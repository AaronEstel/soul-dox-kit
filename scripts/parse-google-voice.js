#!/usr/bin/env node
// Parse Google Voice call logs into daily timeline entries.
// Resolves phone numbers to names using Google Contacts VCF.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const VOICE_DIR = path.join(RAW, 'google/extracted/Takeout/Voice/Calls');
const CONTACTS_FILE = path.join(RAW, 'google/extracted/Takeout/Contacts/All Contacts/All Contacts.vcf');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = '_raw/google/extracted/Takeout/Voice/Calls/';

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

// Build phone → name map from VCF
function loadContacts() {
  const map = {};
  if (!fs.existsSync(CONTACTS_FILE)) return map;
  const vcf = fs.readFileSync(CONTACTS_FILE, 'utf8');
  const cards = vcf.split('BEGIN:VCARD').slice(1);
  for (const card of cards) {
    const nameMatch = card.match(/^FN:(.+)$/m);
    const name = nameMatch ? nameMatch[1].trim() : null;
    if (!name) continue;
    const tels = [...card.matchAll(/^TEL[^:]*:(.+)$/gm)].map(m => m[1].replace(/[\s\-().]/g, ''));
    for (const tel of tels) {
      // Normalize: strip leading 1 for US numbers
      const normalized = tel.replace(/^\+?1?(\d{10})$/, '$1');
      if (normalized.length >= 10) map[normalized] = name;
      map[tel] = name;
    }
  }
  return map;
}

// Normalize phone number for lookup
function normalizePhone(num) {
  return num.replace(/^\+?1?(\d{10})$/, '$1');
}

// Parse duration from HTML: title="PT41S" or title="PT1M23S"
function parseDuration(html) {
  const m = html.match(/title="PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/);
  if (!m) return null;
  const h = parseInt(m[1] || 0), min = parseInt(m[2] || 0), s = parseInt(m[3] || 0);
  if (h) return `${h}h ${min}m`;
  if (min) return `${min}m ${s}s`;
  return `${s}s`;
}

const contacts = loadContacts();
console.log(`Loaded ${Object.keys(contacts).length} contact phone entries`);

// Filename: "+12692491665 - Placed - 2025-05-26T19_44_49Z.html"
const byDate = {};
let count = 0;

if (!fs.existsSync(VOICE_DIR)) {
  console.log('No Voice/Calls directory found');
  process.exit(0);
}

for (const file of fs.readdirSync(VOICE_DIR).filter(f => f.endsWith('.html'))) {
  const m = file.match(/^(\+?\d+)\s+-\s+(\w+)\s+-\s+(\d{4}-\d{2}-\d{2})T/);
  if (!m) continue;

  const [, rawNum, type, date] = m;
  const normalized = normalizePhone(rawNum);
  const name = contacts[normalized] || contacts[rawNum] || rawNum;
  const html = fs.readFileSync(path.join(VOICE_DIR, file), 'utf8');
  const duration = parseDuration(html);

  const durationNote = duration ? ` (${duration})` : '';
  const line = `- **Google Voice**: ${type} call ${type === 'Placed' ? 'to' : 'from'} ${name}${durationNote} — *Source: ${SRC}${file}*`;

  if (!byDate[date]) byDate[date] = [];
  byDate[date].push(line);
  count++;
}

let created = 0, updated = 0, skipped = 0;
for (const [d, lines] of Object.entries(byDate).sort()) {
  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Calls: ${count} across ${Object.keys(byDate).length} dates`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
