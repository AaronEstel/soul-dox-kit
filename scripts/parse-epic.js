#!/usr/bin/env node
// Epic Games: finds the "Your Epic Games Receipt" emails in the Gmail mbox (gigabytes, so streamed) and saves each
// receipt's items, prices and total to _raw/epic/receipts.json, then writes the day lines with sources/epic.js (which
// also reads the account export's PDFs). Rescans only when the mbox is newer than the saved receipts (--rescan forces).
//
// Usage: node scripts/parse-epic.js [--rescan] [--dry|--check]

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { RAW } = require('./lib/paths');

const MBOX = path.join(RAW, 'google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox');
const OUT = path.join(RAW, 'epic', 'receipts.json');

function qp(s) { return Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'); }
function receipt(msg) {
  const date = Date.parse((msg.match(/^Date: (.+)$/m) || [])[1] || '');
  const i = msg.search(/Content-Type: text\/html/i);
  if (isNaN(date) || i < 0) return null;
  const head = msg.slice(i, i + 400);
  let body = msg.slice(i).split(/\r?\n\r?\n/).slice(1).join('\n\n').split(/\n--[^\n]+/)[0];
  if (/quoted-printable/i.test(head)) body = qp(body);
  else if (/base64/i.test(head)) body = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  const cells = body.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|td|th|h\d|li|span)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const from = cells.findIndex((c) => /^Price:$/i.test(c));
  const to = cells.findIndex((c, j) => j > from && /^(Discounts?:|TOTAL:|Subtotal:|Tax)/i.test(c));
  if (from < 0 || to < 0) return null;
  const items = [];
  const row = cells.slice(from + 1, to);
  for (let j = 0; j + 2 < row.length + 1; j += 3) {
    const [name, publisher, price] = row.slice(j, j + 3);
    if (name && /\$|USD|€|£/.test(price || '')) items.push({ name, publisher, price: price.replace(/\s*USD$/, '') });
  }
  const total = (cells[cells.findIndex((c) => /^TOTAL:$/i.test(c)) + 1] || '').replace(/\s*USD$/, '');
  return items.length ? { ms: date, items, total } : null;
}


async function scan() {
  const found = [];
  let cur = [], keep = false, inHead = false;
  const flush = () => { if (keep) { const r = receipt(cur.join('\n')); if (r) found.push(r); } cur = []; keep = false; };
  const rl = readline.createInterface({ input: fs.createReadStream(MBOX, { highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (/^From \S+ /.test(line)) { flush(); inHead = true; } else if (inHead && line === '') inHead = false;
    if (inHead && /^Subject: Your Epic Games Receipt/i.test(line)) keep = true;
    if (keep || inHead) cur.push(line);
  }
  flush();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(found, null, 1));
  console.log(`Epic Games: saved ${found.length} receipts from the Gmail export to _raw/epic/receipts.json`);
}

(async () => {
  const stale = fs.existsSync(MBOX) && (!fs.existsSync(OUT) || fs.statSync(OUT).mtimeMs < fs.statSync(MBOX).mtimeMs);
  if (stale || (process.argv.includes('--rescan') && fs.existsSync(MBOX))) await scan();
  require('./run-source').run('epic', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
})().catch((e) => { console.error(e); process.exit(1); });
