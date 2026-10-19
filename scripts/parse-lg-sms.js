#!/usr/bin/env node
// Add the text messages from an LG feature phone's own export (config.devices.lgSms; see lib/lg-sms.js) to the
// daily timeline: one stub line per correspondent per day (UTC, like the other parsers), labelled
// "**Texts: Name**" so summaries can be added after the label later without breaking the dedupe.
// Service short codes and unknown numbers are left out. Full text is in source-dump.js --only=texts.
//
// Usage: node scripts/parse-lg-sms.js [--dry]

const fs = require('fs');
const path = require('path');
const { loadLgTexts } = require('./lib/lg-sms');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');
const { DATA } = require('./lib/paths');

const dry = process.argv.includes('--dry');
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const DAILY = path.join(DATA, 'timeline/daily');

const groups = {}; // "day|name" → { first, count }
for (const t of loadLgTexts(findRaw())) {
  const known = t.people.filter(p => p !== 'an unknown number' && p !== null);
  if (!known.length) continue;
  const name = known.length > 1 ? known.join(' and ') : known[0];
  const day = new Date(t.ms).toISOString().slice(0, 10);
  const g = (groups[`${day}|${name}`] ||= { day, name, first: t.ms, count: 0, file: t.file });
  g.count++;
}

let created = 0, updated = 0, added = 0;
const byDay = {};
for (const g of Object.values(groups)) {
  const time = new Date(g.first).toISOString().slice(11, 16);
  const line = `- [${time}] **Texts: ${g.name}** (${g.count} message${g.count > 1 ? 's' : ''}) — *Source: _raw/${g.file}*`;
  (byDay[g.day] ||= []).push(redactDeadnames(maskPII(line)));
}
for (const [day, lines] of Object.entries(byDay).sort()) {
  const file = path.join(DAILY, `${day}.md`);
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const label = l => l.match(/\*\*Texts: [^*]+\*\*/)[0];
  const fresh = lines.filter(l => !existing.includes(label(l)));
  if (!fresh.length) continue;
  if (!existing) {
    if (!dry) fs.writeFileSync(file, `# ${day}\n\n## Events\n${fresh.join('\n')}\n`);
    created++; added += fresh.length;
    continue;
  }
  const L = existing.split('\n');
  let i = L.findIndex(l => /^## Events/.test(l));
  if (i < 0) { L.splice(1, 0, '', '## Events'); i = 2; }
  let j = i + 1;
  while (j < L.length && !/^## /.test(L[j])) j++;
  while (j > i + 1 && L[j - 1].trim() === '') j--;
  L.splice(j, 0, ...fresh);
  if (!dry) fs.writeFileSync(file, L.join('\n'));
  updated++; added += fresh.length;
}
console.log(`${dry ? '[dry] ' : ''}${added} lines: ${created} new day files, ${updated} updated`);
