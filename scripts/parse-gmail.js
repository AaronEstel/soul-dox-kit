#!/usr/bin/env node
// Gmail, from Google Takeout's mbox (_raw/google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox).
// The mbox is gigabytes, so this streams it once and saves each message's date, sender, recipient, subject and
// whether it was sent (spam and trash left out) to _raw/gmail/headers.jsonl, the text of the owner's sent mail
// (its plain-text part, decoded, without the quoted message it replies to or a signature) to _raw/gmail/sent.jsonl,
// and the text of the other messages in the threads the owner wrote in to _raw/gmail/replies.jsonl;
// sources/gmail.js writes the day lines from those. A later run rescans only when the mbox is newer than what was
// saved, or sent.jsonl is missing (--rescan forces it).
//
// Usage: node scripts/parse-gmail.js [--rescan] [--dry|--check]

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { RAW } = require('./lib/paths');
const { decodeMime, nameOf, splitPart, messageText } = require('./lib/mail');

const MBOX = path.join(RAW, 'google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox');
const OUT = path.join(RAW, 'gmail', 'headers.jsonl');
const SENT = path.join(RAW, 'gmail', 'sent.jsonl');
const REPLIES = path.join(RAW, 'gmail', 'replies.jsonl');

// Two passes over the mbox. The first saves every message's headers and the text of the owner's sent mail, and
// notes the threads (X-GM-THRID) the owner wrote in; the second saves the text of the other messages in those
// threads (what was replied to and the replies), since a thread's messages aren't in order in the mbox.
async function scan() {
  const threads = new Set();
  const first = await pass({ headersTo: `${OUT}.tmp`, bodiesTo: `${SENT}.tmp`, want: (r) => r.sent, saw: (r) => { if (r.sent && r.thread) threads.add(r.thread); } });
  const second = await pass({ bodiesTo: `${REPLIES}.tmp`, want: (r) => !r.sent && r.thread && threads.has(r.thread) });
  fs.renameSync(`${OUT}.tmp`, OUT);
  fs.renameSync(`${SENT}.tmp`, SENT);
  fs.renameSync(`${REPLIES}.tmp`, REPLIES);
  console.log(`Gmail: saved ${first.n} messages' headers (${first.skipped} spam, trash or undated left out) to _raw/gmail/headers.jsonl, the text of ${first.bodies} sent ones to _raw/gmail/sent.jsonl, and of ${second.bodies} others in the ${threads.size} threads they're in to _raw/gmail/replies.jsonl`);
}

async function pass({ headersTo, bodiesTo, want, saw = () => {} }) {
  const out = headersTo && fs.createWriteStream(headersTo), bodyOut = fs.createWriteStream(bodiesTo);
  let n = 0, skipped = 0, bodies = 0, head = {}, key = null, inHead = false;
  let collecting = null, buf = [], size = 0;   // a wanted message's header record and its raw lines
  const finish = () => {
    if (!collecting) return;
    const { headers } = splitPart(`Content-Type: ${collecting.ct || 'text/plain'}\nContent-Transfer-Encoding: ${collecting.cte || '7bit'}\n\n`);
    const text = messageText(headers, buf.join('\n'));
    const { ct, cte, ...rec } = collecting;
    if (text) { bodyOut.write(`${JSON.stringify({ ...rec, text })}\n`); bodies++; }
    collecting = null; buf = []; size = 0;
  };
  const done = () => {
    if (!Object.keys(head).length) return;
    const labels = (head['x-gmail-labels'] || '').toLowerCase();
    const ms = Date.parse((head.date || '').trim());
    if (labels.includes('spam') || labels.includes('trash') || !Number.isFinite(ms)) { skipped++; return; }
    const rec = { ms, sent: labels.includes('sent'), from: decodeMime(nameOf(head.from)), to: decodeMime(nameOf(head.to)), subject: decodeMime(head.subject || '(no subject)').slice(0, 100) };
    if (out) out.write(`${JSON.stringify(rec)}\n`);
    const full = { ...rec, thread: (head['x-gm-thrid'] || '').trim() };
    saw(full);
    if (want(full)) collecting = { ms, thread: full.thread, from: rec.from, to: rec.to, cc: decodeMime(nameOf(head.cc)), subject: rec.subject, ct: head['content-type'], cte: head['content-transfer-encoding'] };
    n++;
  };
  const rl = readline.createInterface({ input: fs.createReadStream(MBOX), crlfDelay: Infinity });
  for await (const line of rl) {
    if (/^From \S+ \w{3} \w{3}/.test(line)) { if (inHead) done(); finish(); head = {}; key = null; inHead = true; continue; }
    if (!inHead) {
      if (collecting && size < 5e6) { const l = line.replace(/^>(>*From )/, '$1'); buf.push(l); size += l.length; }   // attachments past 5 MB aren't text
      continue;
    }
    if (line === '') { done(); head = {}; key = null; inHead = false; continue; }
    if ((line[0] === ' ' || line[0] === '\t') && key) { head[key] += ` ${line.trim()}`; continue; }
    const c = line.indexOf(':');
    if (c > 0) {
      key = line.slice(0, c).toLowerCase();
      if (['date', 'from', 'to', 'cc', 'subject', 'x-gmail-labels', 'x-gm-thrid', 'content-type', 'content-transfer-encoding'].includes(key)) head[key] = line.slice(c + 1).trimStart(); else key = null;
    }
  }
  if (inHead) done();
  finish();
  await Promise.all([out && new Promise((r) => out.end(r)), new Promise((r) => bodyOut.end(r))]);
  return { n, skipped, bodies };
}

(async () => {
  if (!fs.existsSync(MBOX)) { console.log(`no Gmail export at ${MBOX}`); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const stale = !fs.existsSync(OUT) || !fs.existsSync(SENT) || !fs.existsSync(REPLIES) || fs.statSync(OUT).mtimeMs < fs.statSync(MBOX).mtimeMs;
  if (stale || process.argv.includes('--rescan')) await scan();
  require('./run-source').run('gmail', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
})().catch((e) => { console.error(e); process.exit(1); });
