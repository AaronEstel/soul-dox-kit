#!/usr/bin/env node
// Epic Games: the account data export (a zip of PDFs, unpacked under _raw/epic/extracted/) and the "Your Epic
// Games Receipt" emails in the Gmail export. Adds to the daily timeline:
//   **Epic Games: account created**
//   **Epic Games: first played <game>**      the day a game first connected to the account (usually its first
//                                            launch), from the export's list of apps with consent to account data
//   **Epic Games: linked <service>**         Xbox, PlayStation, Nintendo, Steam… accounts, and Prime Gaming or Luna
//   **Epic Games Store: <item>**             each item on a receipt: claimed free (with its usual price) or bought
//   **Epic Games: Fortnite seasons**         season levels, wins and battle passes, on the day of the export
// The export's purchase table has amounts but no item names (and its columns don't line up once extracted), so
// purchases come from the receipts; the Gmail export only has receipts up to when it was made.
// PDFs are read with poppler's pdftotext (Git for Windows ships it). No identifiers are copied: no account IDs,
// addresses, card details, codes or linked accounts' names.
//
// Usage: node scripts/parse-epic.js [--dry]

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const { RAW } = require('./lib/paths');
const { insertDaily } = require('./lib/daily-insert');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');

const dry = process.argv.includes('--dry');
const DIR = path.join(RAW, 'epic', 'extracted');
const MBOX = path.join(RAW, 'google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox');
const rel = (p) => `_raw/${path.relative(RAW, p).replace(/\\/g, '/')}`;
const mdy = (s) => { const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const byDay = {};
const add = (day, ms, line) => (byDay[day] ||= []).push({ ms, line: redactDeadnames(maskPII(line)) });
const LINKS = { xbl: 'Xbox', psn: 'PlayStation', nintendo: 'Nintendo', steam: 'Steam', github: 'GitHub', google: 'Google', apple: 'Apple', twitch: 'Twitch', discord: 'Discord', facebook: 'Facebook', vk: 'VK', lego: 'LEGO' };

function pdfText(file, layout) {
  try { return execFileSync('pdftotext', [...(layout ? ['-layout'] : []), '-enc', 'UTF-8', file, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }); }
  catch { console.error(`can't read ${file} (pdftotext missing?)`); return ''; }
}

// ── the account report ("…-EpicGamesAccountData.pdf") ──
function fromReport(file) {
  const src = ` — *Source: ${rel(file)}*`;
  const layout = pdfText(file, true), plain = pdfText(file, false);
  const L = layout.split('\n').map((l) => l.trim());
  let n = 0;
  const created = mdy((layout.match(/Created:\s*(\d{1,2}\/\d{1,2}\/\d{4})/) || [])[1] || '');
  if (created) { add(created, 0, `- **Epic Games: account created**${src}`); n++; }

  // apps with consent: "<name>" then "Created at: M/D/YYYY", "Updated at", "Organization Name: …"
  const start = L.findIndex((l) => /^3rd Party Apps with Consent/i.test(l));
  for (let i = start + 1; start >= 0 && i < L.length - 1 && !/^Devices$/.test(L[i]); i++) {
    const m = L[i + 1].match(/^Created at:\s*(\d{1,2}\/\d{1,2}\/\d{4})/);
    if (!m || !L[i]) continue;
    const name = L[i];
    const org = ((L.slice(i + 2, i + 5).find((l) => /^Organization Name:/.test(l)) || '').replace(/^Organization Name:\s*/, '')).trim();
    const day = mdy(m[1]);
    if (/^(prime gaming|luna)$/i.test(name)) add(day, 0, `- **Epic Games: linked ${name}**${org && org !== name ? ` (${org})` : ''}${src}`);
    else add(day, 0, `- **Epic Games: first played ${name}**${org ? ` (${org})` : ''}: the day the game first connected to the Epic account, usually its first launch${src}`);
    n++;
  }

  // linked accounts: "External Auths" rows start with the auth type and carry the date added
  const ea = L.findIndex((l) => /^External Auths$/.test(l));
  for (let i = ea + 1; ea >= 0 && i < L.length && !/^Payment Profile/.test(L[i]); i++) {
    const m = L[i].match(/^([a-z_]+)\s+\S+.*?(\d{1,2}\/\d{1,2}\/\d{4})/);
    if (m) { add(mdy(m[2]), 0, `- **Epic Games: linked ${LINKS[m[1]] || m[1]} account**${src}`); n++; }
  }

  // Fortnite: "Season N / Wins: W …" then "seasonXp: … seasonLevel: L …"; battle pass lines follow in the same order
  const seasons = [...plain.matchAll(/Season (\d+)\s+Wins: (\d+)[^\n]*\s+seasonXp: \d+ seasonLevel: (\d+)/g)].map((m) => ({ n: m[1], wins: +m[2], level: +m[3] }));
  const passes = [...plain.matchAll(/bookLevel: (\d+) purchasedVIP: (true|false)/g)];
  seasons.forEach((s, i) => { if (passes[i]) Object.assign(s, { book: +passes[i][1], vip: passes[i][2] === 'true' }); });
  if (seasons.length) {
    const asOf = new Date(fs.statSync(file).mtimeMs).toISOString().slice(0, 10);
    const text = seasons.map((s) => `Season ${s.n}: level ${s.level}, ${s.wins} win${s.wins === 1 ? '' : 's'}${s.vip ? `, battle pass bought (tier ${s.book})` : ''}`).join('; ');
    add(asOf, 0, `- **Epic Games: Fortnite seasons**: ${text} (the account's Fortnite record as of this export)${src}`);
    n++;
  }
  return n;
}

// ── receipts in the Gmail export ──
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

async function fromReceipts() {
  if (!fs.existsSync(MBOX)) return 0;
  const src = ` — *Source: ${rel(MBOX)}*`;
  let n = 0, cur = [], keep = false, inHead = false;
  const flush = () => {
    if (keep) {
      const r = receipt(cur.join('\n'));
      if (r) {
        const free = /^\$?0(\.00)?$/.test(r.total.replace(/[^\d.$]/g, '')) || /^\$0\.00/.test(r.total);
        const day = new Date(r.ms).toISOString().slice(0, 10), hhmm = new Date(r.ms).toISOString().slice(11, 16);
        for (const it of r.items) {
          const how = free ? `claimed free (usually ${it.price})` : r.items.length === 1 ? `bought for ${r.total}${r.total !== it.price ? ` (listed at ${it.price})` : ''}` : `bought (${it.price}; ${r.total} for the order)`;
          add(day, r.ms, `- [${hhmm}] **Epic Games Store: ${it.name}**${it.publisher ? ` (${it.publisher})` : ''}: ${how}${src}`);
          n++;
        }
      }
    }
    cur = []; keep = false;
  };
  const rl = readline.createInterface({ input: fs.createReadStream(MBOX, { highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (/^From \S+ /.test(line)) { flush(); inHead = true; }
    else if (inHead && line === '') inHead = false;
    if (inHead && /^Subject: Your Epic Games Receipt/i.test(line)) keep = true;
    if (keep || inHead) cur.push(line);
  }
  flush();
  return n;
}

(async () => {
  if (!fs.existsSync(DIR)) { console.log(`no Epic export in ${DIR} (unzip EpicGamesAccountData.zip there)`); return; }
  let n = 0;
  const reports = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/EpicGamesAccountData\.pdf$/i.test(e.name)) reports.push(p); } })(DIR);
  for (const f of reports) n += fromReport(f);
  const r = await fromReceipts();
  const res = insertDaily(byDay, { dry });
  if (dry) for (const [d, xs] of Object.entries(byDay).sort()) for (const x of xs) console.log(d, x.line.slice(0, 200));
  console.log(`${n} lines from the export, ${r} from receipts; ${res.added} added (${res.created} new day files)${dry ? ' [dry run]' : ''}`);
})().catch((e) => { console.error(e); process.exit(1); });
