#!/usr/bin/env node
// Voice recordings that aren't messages (a phone's recorder app, a camera's audio notes): one timeline line per
// recording, on the day it was made (the file's modified time, which copies keep), with its transcript when
// scripts/transcribe-audio.py has written one beside it. Folders come from config.recordings:
//   recordings: [{ dir: 'old-devices/pixel/Recorder', label: 'the Pixel', match: '\\.(m4a|amr)$', dateNote: '…' }]
// (dateNote is added to each line, for a folder whose file times aren't when the recordings were made)
//
// Usage: node scripts/parse-recordings.js [--dry]

const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const { RAW } = require('./lib/paths');
const { insertDaily } = require('./lib/daily-insert');
const { transcript } = require('./lib/voice');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');

const dry = process.argv.includes('--dry');
const AUDIO = /\.(amr|m4a|mp3|wav|ogg|opus|aac|3gp|3ga|awb)$/i;
const oneLine = (s, max) => (s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, '')}…` : s);
const byDay = {};
let n = 0, said = 0;

const seen = new Set();   // a recording carried over to a later phone (same name and size) is listed once
for (const { dir, label, match, dateNote } of config.recordings || []) {
  const root = path.join(RAW, dir);
  if (!fs.existsSync(root)) continue;
  const re = match ? new RegExp(match, 'i') : AUDIO;
  for (const f of fs.readdirSync(root).filter((f) => re.test(f) && AUDIO.test(f)).sort()) {
    const file = path.join(root, f);
    const st = fs.statSync(file);
    if (seen.has(`${f}|${st.size}`)) continue;
    seen.add(`${f}|${st.size}`);
    const ms = st.mtimeMs;
    const t = transcript(file);
    const name = f.replace(/\.[^.]+$/, '');
    const what = t ? `"${oneLine(t, 600).replace(/\b(?!(?:19|20)\d\d\b)\d[\d -]{2,}\d\b/g, '[number]')}"` : 'no words transcribed';
    const line = `- [${new Date(ms).toISOString().slice(11, 16)}] **Voice recording: ${name}**${label ? ` (${label})` : ''}: ${what}${dateNote ? `. ${dateNote}` : ''} — *Source: _raw/${dir.replace(/\\/g, '/')}/${f}*`;
    (byDay[new Date(ms).toISOString().slice(0, 10)] ||= []).push({ ms, line: redactDeadnames(maskPII(line)) });
    n++; if (t) said++;
  }
}
const r = insertDaily(byDay, { dry });
if (dry) for (const [d, xs] of Object.entries(byDay).sort()) for (const x of xs) console.log(d, x.line.slice(0, 220));
console.log(`${n} recordings (${said} with transcripts); ${r.added} lines added${dry ? ' [dry run]' : ''}`);
