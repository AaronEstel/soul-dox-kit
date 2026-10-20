#!/usr/bin/env node
// Gmail, from Google Takeout's mbox (_raw/google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox).
// The mbox is gigabytes, so this streams it once and saves each message's date, sender, recipient, subject and
// whether it was sent (spam and trash left out) to _raw/gmail/headers.jsonl; sources/gmail.js writes the day lines
// from that. A later run rescans only when the mbox is newer than what was saved (--rescan forces it).
//
// Usage: node scripts/parse-gmail.js [--rescan] [--dry|--check]

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { RAW } = require('./lib/paths');

const MBOX = path.join(RAW, 'google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox');
const OUT = path.join(RAW, 'gmail', 'headers.jsonl');

// MIME encoded words: =?UTF-8?B?...?= or =?UTF-8?Q?...?=
function decodeMime(s) {
  if (!s) return '';
  return s.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, _cs, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') return Buffer.from(text, 'base64').toString('utf8');
      return text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (__, h) => String.fromCharCode(parseInt(h, 16)));
    } catch { return text; }
  }).trim();
}
// a From/To header's display name, else its address
function nameOf(v) {
  if (!v) return '';
  const named = v.match(/"([^"]+)"\s*</) || v.match(/^([^<"@,]+?)\s*</);
  if (named) return named[1].trim();
  const email = v.match(/<([^>]+)>/) || v.match(/([^\s,]+@[^\s,]+)/);
  return email ? email[1].trim() : v.trim();
}

async function scan() {
  const out = fs.createWriteStream(`${OUT}.tmp`);
  let n = 0, skipped = 0, head = {}, key = null, inHead = false;
  const done = () => {
    if (!Object.keys(head).length) return;
    const labels = (head['x-gmail-labels'] || '').toLowerCase();
    const ms = Date.parse((head.date || '').trim());
    if (labels.includes('spam') || labels.includes('trash') || !Number.isFinite(ms)) { skipped++; return; }
    out.write(`${JSON.stringify({ ms, sent: labels.includes('sent'), from: decodeMime(nameOf(head.from)), to: decodeMime(nameOf(head.to)), subject: decodeMime(head.subject || '(no subject)').slice(0, 100) })}\n`);
    n++;
  };
  const rl = readline.createInterface({ input: fs.createReadStream(MBOX), crlfDelay: Infinity });
  for await (const line of rl) {
    if (/^From \S+ \w{3} \w{3}/.test(line)) { if (inHead) done(); head = {}; key = null; inHead = true; continue; }
    if (!inHead) continue;
    if (line === '') { done(); head = {}; key = null; inHead = false; continue; }
    if ((line[0] === ' ' || line[0] === '\t') && key) { head[key] += ` ${line.trim()}`; continue; }
    const c = line.indexOf(':');
    if (c > 0) {
      key = line.slice(0, c).toLowerCase();
      if (['date', 'from', 'to', 'subject', 'x-gmail-labels'].includes(key)) head[key] = line.slice(c + 1).trimStart(); else key = null;
    }
  }
  if (inHead) done();
  await new Promise((r) => out.end(r));
  fs.renameSync(`${OUT}.tmp`, OUT);
  console.log(`Gmail: saved ${n} messages' headers (${skipped} spam, trash or undated left out) to _raw/gmail/headers.jsonl`);
}

(async () => {
  if (!fs.existsSync(MBOX)) { console.log(`no Gmail export at ${MBOX}`); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const stale = !fs.existsSync(OUT) || fs.statSync(OUT).mtimeMs < fs.statSync(MBOX).mtimeMs;
  if (stale || process.argv.includes('--rescan')) await scan();
  require('./run-source').run('gmail', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
})().catch((e) => { console.error(e); process.exit(1); });
