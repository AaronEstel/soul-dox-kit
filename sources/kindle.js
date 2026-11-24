// Kindle and Audible, from the Amazon data export (_raw/amazon/extracted/): Kindle/reading-sessions.csv,
// Kindle/titles-completed.csv, Audible/purchase-history.csv (with Audible/library.csv for narrators and length).
// Timeline: a line a day for reading time, one per finished book and one per Audible purchase.

const fs = require('fs');
const path = require('path');

const base = (ctx) => path.join(ctx.RAW, 'amazon', 'extracted');
function parseCsv(text) {
  const rows = [];
  let head = null, i = 0;
  const field = () => {
    if (text[i] === '"') { i++; let v = ''; while (i < text.length) { if (text[i] === '"' && text[i + 1] === '"') { v += '"'; i += 2; } else if (text[i] === '"') { i++; break; } else v += text[i++]; } return v; }
    let v = ''; while (i < text.length && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') v += text[i++]; return v.trim();
  };
  while (i < text.length) {
    const fields = [];
    while (i < text.length && text[i] !== '\n' && text[i] !== '\r') { fields.push(field()); if (text[i] === ',') i++; }
    while (i < text.length && (text[i] === '\n' || text[i] === '\r')) i++;
    if (!fields.length || (fields.length === 1 && fields[0] === '')) continue;
    if (!head) { head = fields; continue; }
    rows.push(Object.fromEntries(head.map((h, j) => [h, fields[j] ?? ''])));
  }
  return rows;
}
const csv = (f) => (fs.existsSync(f) ? parseCsv(fs.readFileSync(f, 'utf8').replace(/^﻿/, '').replace(/\r/g, '')) : []);
const dur = (ms) => { const t = Math.round(ms / 60000); if (t < 1) return '<1m'; const h = Math.floor(t / 60), m = t % 60; return !h ? `${m}m` : !m ? `${h}h` : `${h}h ${m}m`; };
const truncate = (s, n = 60) => (!s || s.length <= n ? s : `${s.slice(0, n).replace(/\s\S*$/, '')}…`);

module.exports = {
  id: 'kindle',
  name: 'Kindle and Audible',
  describe: 'amazon.com → Request your data (Kindle, Audible); unzip into _raw/amazon/extracted/',
  folder: 'amazon/extracted',
  detect: (ctx) => fs.existsSync(path.join(base(ctx), 'Kindle')),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const K = path.join(base(ctx), 'Kindle'), A = path.join(base(ctx), 'Audible');
    const ref = (f) => ({ file: ctx.rel(f) });
    const sf = path.join(K, 'reading-sessions.csv');
    for (const [i, s] of csv(sf).entries()) {
      const day = (s.start_time || '').slice(0, 10), title = s.product_name || '';
      if (day && title && title !== 'Not Available') yield { id: `session:${i}`, kind: 'reading', day, text: truncate(title, 60), data: { ms: parseInt(s.total_reading_milliseconds, 10) || 0 }, ref: ref(sf) };
    }
    const cf = path.join(K, 'titles-completed.csv');
    for (const [i, c] of csv(cf).entries()) {
      const m = (c.asin_date_and_content_type || '').match(/_(\d{4}-\d{2}-\d{2})_/);   // ASIN_YYYY-MM-DD_TYPE
      if (m) yield { id: `done:${i}`, kind: 'finished', day: m[1], text: truncate(c.product_name || 'Unknown', 70), ref: ref(cf) };
    }
    const lib = Object.fromEntries(csv(path.join(A, 'library.csv')).map((x) => [x.ASIN, x]));
    const pf = path.join(A, 'purchase-history.csv');
    for (const [i, p] of csv(pf).entries()) {
      const day = (p['Order Place Date'] || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const l = lib[p.ASIN];
      yield { id: `audible:${i}`, kind: 'audible', day, text: truncate(p['Product Name'] || 'Unknown', 70),
        data: { len: l?.length_in_minutes && l.length_in_minutes !== 'Not Available' ? ` (${dur(parseInt(l.length_in_minutes, 10) * 60000)})` : '', narrator: l?.audiobook_narrator && l.audiobook_narrator !== 'Not Available' ? `, narrated by ${l.audiobook_narrator}` : '' },
        ref: ref(pf) };
    }

    // The Kindle library (Additional Data/Digital.Content.Ownership/*.json, a file a title): books that came in some
    // way the orders don't show, such as free ones and those shared through Amazon Household. Titles in the digital
    // orders or borrows (the amazon plugin's) are left to those; dictionaries, user guides and the Kindle copies that
    // came with a paper book are left out.
    const od = path.join(base(ctx), 'Additional Data', 'Digital.Content.Ownership');
    if (fs.existsSync(od)) {
      const orders = path.join(base(ctx), 'Your Amazon Orders');
      // the amazon plugin keeps paid digital orders (not $0 ones) and every borrow
      const known = new Set([
        ...csv(path.join(orders, 'Digital Content Orders.csv')).filter((r) => r['Component Type'] === 'Price Amount' && parseFloat(r.Price)).map((r) => r.ASIN),
        ...csv(path.join(orders, 'Digital Borrowed Items.csv')).map((r) => r.ASIN),
      ]);
      const HOW = { Purchase: 'added', KindleUnlimited: 'borrowed through Kindle Unlimited', PublicLibraryLending: 'borrowed from the library', Sharing: 'shared through Amazon Household', Prime: 'borrowed through Prime Reading' };
      for (const f of fs.readdirSync(od).filter((f) => f.endsWith('.json')).sort()) {
        let j; try { j = JSON.parse(fs.readFileSync(path.join(od, f), 'utf8')); } catch { continue; }
        const res = j.resource || {}, name = res['Product Name'];
        if (res.resourceType !== 'KindleEBook' || !name || name === 'Not Available' || known.has(res.ASIN)) continue;
        for (const r of j.rights || []) {
          const how = HOW[r.origin?.originType], time = Date.parse(r.acquiredDate || '');
          if (!how || !Number.isFinite(time) || known.has(`${res.ASIN}:${r.acquiredDate}`)) continue;
          known.add(`${res.ASIN}:${r.acquiredDate}`);   // the export lists some titles twice
          yield { id: `owned:${res.ASIN}:${r.acquiredDate}`, kind: 'acquired', time, text: truncate(name, 70), data: { how }, ref: ref(path.join(od, f)) };
        }
      }
    }
  },

  lines(records) {
    const out = [];
    const books = {};
    for (const r of records.filter((r) => r.kind === 'reading')) books[r.text] = (books[r.text] || 0) + r.data.ms;
    const sorted = Object.entries(books).sort((a, b) => b[1] - a[1]);
    if (sorted.length) out.push({ label: 'Kindle', text: `${dur(sorted.reduce((s, [, ms]) => s + ms, 0))} reading — ${sorted.slice(0, 3).map(([t]) => `"${t}"`).join(', ')}${sorted.length > 3 ? ` + ${sorted.length - 3} more` : ''}`, ref: records.find((r) => r.kind === 'reading').ref });
    for (const r of records.filter((r) => r.kind === 'finished')) out.push({ label: 'Kindle', text: `finished "${r.text}"`, ref: r.ref });
    for (const r of records.filter((r) => r.kind === 'audible')) out.push({ label: 'Audible', text: `purchased "${r.text}"${r.data.len}${r.data.narrator}`, ref: r.ref });
    const got = records.filter((r) => r.kind === 'acquired');
    const byHow = {};
    for (const r of got) (byHow[r.data.how] ||= new Set()).add(`"${r.text}"`);
    for (const [how, titles] of Object.entries(byHow)) out.push({ label: 'Kindle library', text: `${how} ${[...titles].join(', ')}`, ref: got[0].ref });
    return out;
  },
};
