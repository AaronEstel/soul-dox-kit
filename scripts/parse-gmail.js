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

const MBOX = path.join(RAW, 'google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox');
const OUT = path.join(RAW, 'gmail', 'headers.jsonl');
const SENT = path.join(RAW, 'gmail', 'sent.jsonl');
const REPLIES = path.join(RAW, 'gmail', 'replies.jsonl');
const MAX_BODY = 4000;   // characters of a sent message kept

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

// --- the text of a message: its plain-text part (or its HTML's text), decoded ---
const param = (v, name) => ((v || '').match(new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, 'i')) || [])[1] || '';
function decodeBytes(body, cte) {
  cte = (cte || '').toLowerCase().trim();
  if (cte === 'base64') return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (cte === 'quoted-printable') {
    const s = body.replace(/=\r?\n/g, ''), bytes = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
      else bytes.push(...Buffer.from(s[i], 'utf8'));
    }
    return Buffer.from(bytes);
  }
  return Buffer.from(body, 'utf8');
}
function asText(buf, charset) {
  try { return new TextDecoder((charset || 'utf-8').toLowerCase()).decode(buf); } catch { return buf.toString('utf8'); }
}
// headers of a part (lines up to the first blank one) -> { headers, body }
function splitPart(text) {
  const at = text.search(/\r?\n\r?\n/);
  const rawHead = at < 0 ? text : text.slice(0, at), body = at < 0 ? '' : text.slice(at).replace(/^\r?\n\r?\n/, '');
  const headers = {};
  let key = null;
  for (const l of rawHead.split(/\r?\n/)) {
    if ((l[0] === ' ' || l[0] === '\t') && key) { headers[key] += ` ${l.trim()}`; continue; }
    const c = l.indexOf(':');
    if (c > 0) { key = l.slice(0, c).toLowerCase(); headers[key] = l.slice(c + 1).trim(); }
  }
  return { headers, body };
}
// { plain, html } found in a part, recursing into multiparts
function textOf(headers, body, found = {}) {
  const ct = (headers['content-type'] || 'text/plain').toLowerCase();
  if (ct.startsWith('multipart/')) {
    const b = param(headers['content-type'], 'boundary');
    if (!b) return found;
    for (const chunk of body.split(`--${b}`).slice(1)) {
      if (chunk.startsWith('--')) break;
      const p = splitPart(chunk.replace(/^\r?\n/, ''));
      textOf(p.headers, p.body, found);
    }
    return found;
  }
  if (/attachment/i.test(headers['content-disposition'] || '')) return found;
  if (ct.startsWith('text/plain') && found.plain == null) found.plain = asText(decodeBytes(body, headers['content-transfer-encoding']), param(ct, 'charset'));
  else if (ct.startsWith('text/html') && found.html == null) found.html = asText(decodeBytes(body, headers['content-transfer-encoding']), param(ct, 'charset'));
  return found;
}
const fromHtml = (h) => h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
  .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
// what the owner wrote: the quoted message, the forwarded one and the signature cut off
function ownWords(text) {
  const lines = text.replace(/\r/g, '').split('\n'), keep = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*>/.test(l)) continue;
    if (/^On .{6,200}wrote:\s*$/.test(l) || (/^On .{6,200}$/.test(l) && /wrote:\s*$/.test(lines[i + 1] || '') && (lines[i + 1] || '').length < 120)) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)/i.test(l) || /^_{20,}$/.test(l.trim()) || /^From: .+/.test(l) && /^(Sent|Date): /.test(lines[i + 1] || '')) {
      if (/Forwarded/i.test(l)) keep.push('[forwarded a message]');
      break;
    }
    if (l === '-- ' || l === '--') break;   // a signature
    if (/^Sent from my (iPhone|iPad|Android|phone|Samsung|Galaxy)/i.test(l.trim()) || /^Get Outlook for /i.test(l.trim())) continue;
    keep.push(l);
  }
  const s = keep.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return s.length <= MAX_BODY ? s : `${s.slice(0, MAX_BODY).replace(/\s+\S*$/, '')}…`;
}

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
    const found = textOf(headers, buf.join('\n'));
    const text = ownWords(found.plain != null ? found.plain : found.html != null ? fromHtml(found.html) : '');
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
