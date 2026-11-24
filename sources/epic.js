// Epic Games: the account data export (a zip of PDFs, unpacked under _raw/epic/extracted/; read with poppler's
// pdftotext, which Git for Windows ships) and the "Your Epic Games Receipt" emails, which scripts/parse-epic.js finds
// in the Gmail mbox and saves to _raw/epic/receipts.json. Timeline:
//   **Epic Games: account created**
//   **Epic Games: first played <game>**      the day a game first connected to the account (usually its first launch)
//   **Epic Games: linked <service>**         Xbox, PlayStation, Nintendo, Steam… accounts, and Prime Gaming or Luna
//   **Epic Games Store: <item>**             each item on a receipt: claimed free (with its usual price) or bought
//   **Epic Games: Fortnite seasons**         season levels, wins and battle passes, on the day of the export
// No identifiers are copied: no account ids, addresses, card details, codes or linked accounts' names.

const fs = require('fs');
const path = require('path');
const { tool } = require('../scripts/lib/documents');   // finds pdftotext in Git's folder too, where a scheduled run's PATH lacks it

const mdy = (s) => { const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const LINKS = { xbl: 'Xbox', psn: 'PlayStation', nintendo: 'Nintendo', steam: 'Steam', github: 'GitHub', google: 'Google', apple: 'Apple', twitch: 'Twitch', discord: 'Discord', facebook: 'Facebook', vk: 'VK', lego: 'LEGO' };

function pdfText(file, layout) {
  const text = tool('pdftotext', [...(layout ? ['-layout'] : []), '-enc', 'UTF-8', file, '-']);
  if (text == null) console.error(`can't read ${file} (pdftotext missing?)`);
  return text || '';
}

// ── the account report ("…-EpicGamesAccountData.pdf") ──
function fromReport(file, add, rel) {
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


// the report's lines, as { day, ms, line } (line without its source)
function reportLines(file) {
  const out = [];
  const add = (day, ms, line) => out.push({ day, ms, line: line.replace(/ — \*Source:.*$/, '') });
  const rel = () => '';
  fromReport.call(null, file, add, rel);
  return out;
}

module.exports = {
  id: 'epic',
  name: 'Epic Games',
  describe: 'epicgames.com → Account → Download your account data; unzip into _raw/epic/extracted/ (receipts come from Gmail via scripts/parse-epic.js)',
  folder: 'epic',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'epic', 'extracted')),
  dedupe: 'label',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const dir = path.join(ctx.RAW, 'epic', 'extracted');
    const reports = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/EpicGamesAccountData\.pdf$/i.test(e.name)) reports.push(p); } })(dir);
    for (const f of reports) {
      for (const [i, l] of reportLines(f).entries()) if (l.day) yield { id: `${path.basename(f)}:${i}`, kind: 'account', day: l.day, data: { line: l.line }, ref: { file: ctx.rel(f) } };
    }
    const rf = path.join(ctx.RAW, 'epic', 'receipts.json');
    if (!fs.existsSync(rf)) return;
    const mbox = '_raw/google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox';
    for (const [i, r] of JSON.parse(fs.readFileSync(rf, 'utf8')).entries()) {
      const free = /^\$?0(\.00)?$/.test(r.total.replace(/[^\d.$]/g, '')) || /^\$0\.00/.test(r.total);
      for (const [j, it] of r.items.entries()) {
        const how = free ? `claimed free (usually ${it.price})` : r.items.length === 1 ? `bought for ${r.total}${r.total !== it.price ? ` (listed at ${it.price})` : ''}` : `bought (${it.price}; ${r.total} for the order)`;
        yield { id: `receipt:${i}:${j}`, kind: 'store', time: r.ms, text: it.name, data: { line: `- **Epic Games Store: ${it.name}**${it.publisher ? ` (${it.publisher})` : ''}: ${how}` }, ref: { file: mbox } };
      }
    }
  },

  // each record already carries its finished line; split it into label and what follows
  lines(records) {
    return records.map((r) => {
      const m = r.data.line.match(/^- (?:\[\d\d:\d\d\] )?\*\*([^*]+)\*\*([\s\S]*)$/);
      return { label: m[1], after: m[2], ref: r.ref, ...(r.kind === 'store' ? { time: r.time } : {}) };
    });
  },
};
