#!/usr/bin/env node
// Adds the files in each copied phone's Download folder to the daily timeline, one line per phone per day
// (by the file's modified time, which the copies kept), so documents, saved images and AI images show up
// on the day they landed on the phone. Names are cleaned: hashes and long ID numbers are dropped, and Sora's
// "20250331_2306_<title>_remix_<id>.png" files become their title. A file already seen on an earlier phone
// (same name and size, carried over at setup) is counted only once, on the phone it first appeared on.
//
// Usage: node scripts/parse-phone-downloads.js [--dry]

const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const { insertDaily, findRaw } = require('./lib/daily-insert');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');

// Phones whose Download folder was copied: [{ dir: '<folder under _raw/old-devices>', label: 'the Pixel', sub: 'Download' }],
// oldest phone first, so carried-over files stay with the phone they were downloaded on (config.devices.downloads).
const PHONES = config.devices.downloads;
const dry = process.argv.includes('--dry');
const RAW = findRaw();
const IMG = /\.(png|jpe?g|webp|gif|heic)$/i, VID = /\.(mp4|webm|mov|3gp)$/i;

function clean(name) {
  let n = name.replace(/\.[^.]+$/, '');
  const sora = n.match(/^\d{8}_\d{4}_(.+?)_remix_[0-9a-z]+$/i);
  if (sora) return sora[1];
  n = n.replace(/^https?_+/, '').replace(/[_+]+/g, ' ').replace(/%20/g, ' ');
  n = n.split(/[\s-]+/).filter(t => !/^[0-9a-f]{16,}$/i.test(t) && !/^\d{6,}$/.test(t) && !/^[0-9a-z]{20,}$/i.test(t)).join(' ');
  n = n.replace(/\s+/g, ' ').trim();
  return n.length >= 3 && /[a-z]{3}/i.test(n) ? n.slice(0, 80) : '';
}
const KINDS = { pdf: 'PDF', xls: 'spreadsheet', xlsx: 'spreadsheet', csv: 'spreadsheet', vcf: 'contact card', 'x-vcard': 'contact card', zip: 'ZIP', apk: 'app installer', mp3: 'audio file', m4a: 'audio file', txt: 'text file', epub: 'ebook', docx: 'document', doc: 'document' };
const kind = f => IMG.test(f) ? 'image' : VID.test(f) ? 'video' : KINDS[(f.split('.').pop() || '').toLowerCase()] || 'file';
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;

const seen = new Set();
const byDay = {};
let total = 0;
for (const ph of PHONES) {
  const dir = path.join(RAW, 'old-devices', ph.dir, ph.sub);
  if (!fs.existsSync(dir)) continue;
  const days = {};
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith('.')) continue;
    const st = fs.statSync(path.join(dir, f));
    if (!st.isFile()) continue;
    const key = `${f}|${st.size}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ms = st.mtimeMs;
    (days[new Date(ms).toISOString().slice(0, 10)] ||= []).push({ f, ms });
  }
  const src = `_raw/old-devices/${ph.dir}/${ph.sub}/`;
  for (const [d, xs] of Object.entries(days)) {
    xs.sort((a, b) => a.ms - b.ms);
    const kinds = {};
    for (const x of xs) kinds[kind(x.f)] = (kinds[kind(x.f)] || 0) + 1;
    const summary = Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => plural(n, k)).join(', ');
    // documents and videos first, then image titles
    const named = [...xs.filter(x => !IMG.test(x.f)), ...xs.filter(x => IMG.test(x.f))].map(x => clean(x.f)).filter(Boolean);
    const counts = {};
    for (const n of named) counts[n] = (counts[n] || 0) + 1;
    const list = Object.entries(counts).map(([n, c]) => (c > 1 ? `${n} (${c})` : n));
    const shown = list.slice(0, 12).join('; ') + (list.length > 12 ? `; and ${list.length - 12} more` : '');
    const t = new Date(xs[0].ms).toISOString().slice(11, 16);
    const line = `- [${t}] **Downloaded on ${ph.label}** (${summary})${shown ? `: ${shown}` : ''} — *Source: ${src}*`;
    (byDay[d] ||= []).push({ ms: xs[0].ms, line: redactDeadnames(maskPII(line)) });
    total += xs.length;
  }
}
if (dry) for (const [d, xs] of Object.entries(byDay).sort()) for (const e of xs) console.log(d, e.line.slice(0, 240));
const r = insertDaily(byDay, { dry });
console.log(`${total} files; ${dry ? '[dry] ' : ''}${r.added} lines: ${r.created} new day files, ${r.updated} updated`);
