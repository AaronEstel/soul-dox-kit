#!/usr/bin/env node
// Add the texts and calls from the Android phones in config.devices.smsExports (see lib/android-sms.js) to
// the daily timeline: one stub line per conversation per day ("**Texts: Name**", group texts named like the
// Messenger groups) and one per person per day for calls ("**Calls: Name**"), filed by UTC like the other
// parsers, so summaries can be added after the label later without breaking the dedupe. Short codes and
// unknown numbers are left out; their messages are still in source-dump.js --only=texts.
//
// Usage: node scripts/parse-android-sms.js [--dry]

const fs = require('fs');
const path = require('path');
const { loadAndroidTexts, loadAndroidCalls, KNOWN } = require('./lib/android-sms');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

const dry = process.argv.includes('--dry');
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const RAW = findRaw();
const DAILY = path.join(DATA, 'timeline/daily');
const day = ms => new Date(ms).toISOString().slice(0, 10);
const time = ms => new Date(ms).toISOString().slice(11, 16);

function groupName(people) {
  const known = people.filter(p => KNOWN(p) && p !== config.owner.name);
  if (!known.length) return null;
  const shown = known.slice(0, 3);
  const others = people.length - shown.length;
  if (others > 0) return `${shown.join(', ')} and ${others} other${others > 1 ? 's' : ''}`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0];
}

const lines = {}; // day → [{ ms, line }]
const push = (ms, line) => (lines[day(ms)] ||= []).push({ ms, line: redactDeadnames(maskPII(line)) });

const texts = {};
for (const t of loadAndroidTexts(RAW)) {
  const name = groupName(t.people);
  if (!name) continue;
  const g = (texts[`${day(t.ms)}|${name}`] ||= { name, first: t.ms, count: 0, file: t.file });
  g.count++;
}
for (const g of Object.values(texts))
  push(g.first, `- [${time(g.first)}] **Texts: ${g.name}** (${g.count} message${g.count > 1 ? 's' : ''}) — *Source: _raw/${g.file}*`);

const calls = {};
for (const c of loadAndroidCalls(RAW)) {
  if (!KNOWN(c.person) || c.person === config.owner.name || c.type === 'blocked') continue;
  const g = (calls[`${day(c.ms)}|${c.person}`] ||= { person: c.person, first: c.ms, talked: 0, seconds: 0, missed: 0, file: c.file });
  if (['incoming', 'outgoing', 'answered elsewhere'].includes(c.type) && c.seconds > 0) { g.talked++; g.seconds += c.seconds; }
  else g.missed++;
}
for (const g of Object.values(calls)) {
  const parts = [];
  if (g.talked) parts.push(`${g.talked} call${g.talked > 1 ? 's' : ''}, ${g.seconds < 60 ? 'under a minute' : `${Math.round(g.seconds / 60)} min`}`);
  if (g.missed) parts.push(`${g.missed} missed or unanswered`);
  push(g.first, `- [${time(g.first)}] **Calls: ${g.person}** (${parts.join('; ')}) — *Source: _raw/${g.file}*`);
}

let created = 0, updated = 0, added = 0;
const label = l => l.match(/\*\*(?:Texts|Calls): [^*]+\*\*/)[0];
// A contact renamed since the last run ("Sam" -> "Sam (work)") gives the same
// conversation a new label, so a line is also treated as present when the day already has a Texts/Calls
// line starting in the same minute.
const timeKey = l => (l.match(/^- \[\d\d:\d\d\] \*\*(?:Texts|Calls):/) || [null])[0];
for (const [d, entries] of Object.entries(lines).sort()) {
  const file = path.join(DAILY, `${d}.md`);
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const fresh = entries.sort((a, b) => a.ms - b.ms).map(e => e.line)
    .filter(l => !existing.includes(label(l)) && !(timeKey(l) && existing.includes(timeKey(l))));
  if (!fresh.length) continue;
  if (dry) for (const l of fresh) console.log(d, l);
  if (!existing) {
    if (!dry) fs.writeFileSync(file, `# ${d}\n\n## Events\n${fresh.join('\n')}\n`);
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
