#!/usr/bin/env node
// Parse Google Voice call logs into daily timeline entries.
// Resolves phone numbers to names using Google Contacts VCF.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');
const { transcript } = require('./lib/voice');

const VOICE_DIR = path.join(RAW, 'google/extracted/Takeout/Voice/Calls');
const CONTACTS_FILE = path.join(RAW, 'google/extracted/Takeout/Contacts/All Contacts/All Contacts.vcf');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = '_raw/google/extracted/Takeout/Voice/Calls/';

// Entries are { key, line, quote }. A call already in the day file is found by its key (the call's type and time
// in the source file name, which survive redact-pii's masking of the number), not by its whole line; when a
// voicemail's transcript arrives later, its quote is put into that line.
function appendLines(filePath, dateStr, entries) {
  if (!entries.length) return 'noop';
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${entries.map(e => maskPII(e.line)).join('\n')}\n`);
    return 'created';
  }
  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  let changed = false;
  const toAdd = [];
  for (const e of entries) {
    const i = lines.findIndex(l => l.includes('**Google Voice**') && l.includes(e.key));
    if (i < 0) { toAdd.push(maskPII(e.line)); continue; }
    if (e.quote && !lines[i].includes(': "')) { lines[i] = lines[i].replace(' — *Source:', `${maskPII(e.quote)} — *Source:`); changed = true; }
  }
  if (!toAdd.length && !changed) return 'skipped';
  const text = lines.join('\n');
  fs.writeFileSync(filePath, toAdd.length ? text.trimEnd() + '\n' + toAdd.join('\n') + '\n' : text);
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
  const head = `- **Google Voice**: ${type} call ${type === 'Placed' ? 'to' : 'from'} ${name}${durationNote}`;
  const src = ` — *Source: ${SRC}${file}*`;
  // a voicemail's recording sits beside its page; transcribe-audio.py writes its transcript beside that. Codes,
  // phone and account numbers said aloud are masked (runs of four or more digits that aren't years).
  const heard = type === 'Voicemail' && transcript(path.join(VOICE_DIR, file.replace(/\.html$/, '.mp3')));
  const said = heard && !/^Welcome to Google Voice/i.test(heard) ? heard : null;   // not the service's own greeting
  const quote = said ? `: "${maskPII(said).replace(/\b(?!(?:19|20)\d\d\b)\d[\d -]{2,}\d\b/g, '[number]')}"` : '';
  const line = `${head}${quote}${src}`;

  if (!byDate[date]) byDate[date] = [];
  byDate[date].push({ key: file.replace(/^.*? - (\w+ - [^ ]+)\.html$/, '$1'), line, quote });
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
