// What Amazon's data export says was looked at, beside what was bought (sources/amazon.js): searches, product pages,
// the Prime Video watchlist, Audible listening and Prime Gaming claims. From amazon.com → Request your data (all
// categories), every zip unzipped into _raw/amazon/extracted/:
//   Additional Data/Retail.Search-Data/…Customer-Engagement.csv            shopping searches (about the last 18 months)
//   Your Prime Video Viewing Activity/Search History.csv                   Prime Video searches, by profile
//   Your Listening Activity/Search History.csv                             Amazon Music searches (mostly asked of Alexa)
//   Additional Data/Request All Your Data.Detail Page Glance View Impressions/…csv   product pages opened
//   Your Prime Video Viewing Activity/Watchlist.csv                        titles added to the watchlist
//   Additional Data/Audible.Listening/Account Holder/Listening.csv         Audible listening, by day and book
//   Additional Data/Retail.AmazonGames/AmazonGames.TwitchPrime.ClaimHistory*.csv     games claimed with Prime Gaming
// Timeline: a line a day for each ("Amazon searches", "Amazon product pages", "Prime Video watchlist", "Audible",
// "Prime Gaming"). A search typed a letter at a time is kept as its longest form. Product ids, session ids,
// addresses and IP addresses in these files are not copied.

const fs = require('fs');
const path = require('path');

const base = (ctx) => path.join(ctx.RAW, 'amazon', 'extracted');
function csv(file) {
  if (!fs.existsSync(file)) return [];
  const t = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const rows = [];
  let row = [], v = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { v += '"'; i++; } else if (c === '"') q = false; else v += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(v); v = ''; }
    else if (c === '\n') { row.push(v); v = ''; rows.push(row); row = []; }
    else if (c !== '\r') v += c;
  }
  if (v || row.length) { row.push(v); rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, j) => [h, (r[j] || '').trim()])));
}
const NA = /^(?:Not (?:Available|Applicable)|unknown|)$/i;
const cut = (s, max = 70) => (!s || s.length <= max ? s : `${s.slice(0, max).replace(/[\s,]+\S*$/, '')}…`);
const some = (xs, max, show = (x) => x) => { const u = [...new Set(xs)]; return u.length <= max ? u.map(show).join(', ') : `${u.slice(0, max).map(show).join(', ')} (+ ${u.length - max} more)`; };
const span = (ms) => { const m = Math.round(ms / 60e3); return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${Math.max(1, m)} min`; };
// what was typed toward a longer search ("ba", "baby sh", "baby shark"): keep the longest
const longest = (qs) => { const u = [...new Set(qs.map((q) => q.toLowerCase().trim()).filter(Boolean))]; return u.filter((q) => !u.some((o) => o !== q && o.startsWith(q))); };

const FILES = {
  shop: ['Additional Data', 'Retail.Search-Data', 'Retail.Search-Data.Retail.Customer-Engagement.csv'],
  video: ['Your Prime Video Viewing Activity', 'Search History.csv'],
  music: ['Your Listening Activity', 'Search History.csv'],
  pages: ['Additional Data', 'Request All Your Data.Detail Page Glance View Impressions', 'Request All Your Data.Detail Page Glance View Impressions.csv'],
  watchlist: ['Your Prime Video Viewing Activity', 'Watchlist.csv'],
  audible: ['Additional Data', 'Audible.Listening', 'Account Holder', 'Listening.csv'],
};
const at = (ctx, k) => path.join(base(ctx), ...FILES[k]);
const claims = (ctx) => { const d = path.join(base(ctx), 'Additional Data', 'Retail.AmazonGames'); return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => /ClaimHistory\d*\.csv$/.test(f)).sort().map((f) => path.join(d, f)) : []; };

module.exports = {
  id: 'amazon-activity',
  name: 'Amazon searches, pages and listening',
  describe: 'amazon.com → Request your data (all categories); unzip every zip into _raw/amazon/extracted/',
  folder: 'amazon/extracted',
  family: 'amazon',
  detect: (ctx) => Object.keys(FILES).some((k) => fs.existsSync(at(ctx, k))) || claims(ctx).length > 0,
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const ref = (f) => ({ file: ctx.rel(f) });
    const seen = new Set();
    const once = (id) => (seen.has(id) ? false : (seen.add(id), true));

    for (const r of csv(at(ctx, 'shop'))) {
      const time = Date.parse(r['First Search Time (GMT)']), q = r.Keywords;
      const dept = r['All Department (APS) or Category'] || '';
      if (!time || NA.test(q || '') || /video/i.test(dept)) continue;   // video searches are in Prime Video's own file
      if (once(`search:shop:${time}:${q}`)) yield { id: `search:shop:${time}:${q}`, kind: 'search', time, text: q, data: { where: 'shopping' }, ref: ref(at(ctx, 'shop')) };
    }
    for (const r of csv(at(ctx, 'video'))) {
      const time = Date.parse(r['Search Request Date']);
      const fixed = r['Search Query After Spell Correction'], q = NA.test(fixed || '') ? r['Search Query from Customer'] : fixed;
      if (!time || NA.test(q || '')) continue;
      if (once(`search:video:${time}:${q}`)) yield { id: `search:video:${time}:${q}`, kind: 'search', time, text: q, data: { where: 'Prime Video', child: /child/i.test(r['Customer Profile Age'] || '') }, ref: ref(at(ctx, 'video')) };
    }
    for (const r of csv(at(ctx, 'music'))) {
      const time = Date.parse(r['Event Date']), q = r.Query;
      if (!time || NA.test(q || '')) continue;
      if (once(`search:music:${time}:${q}`)) yield { id: `search:music:${time}:${q}`, kind: 'search', time, text: q, data: { where: 'Amazon Music' }, ref: ref(at(ctx, 'music')) };
    }
    for (const r of csv(at(ctx, 'pages'))) {
      const time = Date.parse(r.creation_date), name = r.product_name;
      if (!time || NA.test(name || '')) continue;
      if (once(`page:${time}:${name}`)) yield { id: `page:${time}:${name.slice(0, 80)}`, kind: 'page', time, text: name, data: { price: +r.website_list_price || +r.merchant_asin_price || 0 }, ref: ref(at(ctx, 'pages')) };
    }
    for (const r of csv(at(ctx, 'watchlist'))) {
      const time = Date.parse(r['Item Added Date']), title = r['Catalog Title'];
      if (!time || NA.test(title || '')) continue;
      if (once(`watchlist:${title}:${time}`)) yield { id: `watchlist:${title}:${time}`, kind: 'watchlist', time, text: title, data: { removed: r.Deleted === '1' }, ref: ref(at(ctx, 'watchlist')) };
    }
    for (const r of csv(at(ctx, 'audible'))) {
      // a long book comes in parts, each row repeated per part: one stretch of listening is one start position
      const day = r['Start Date'], book = (r['Product Name'] || '').replace(/\s*\((?:Un)?abridged\)/i, '').replace(/\s*Part \d+$/i, '').trim();
      const ms = +r['Event Duration Milliseconds'] || 0;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !book || !ms) continue;
      const id = `audible:${day}:${book.slice(0, 60)}:${r['Start Position Milliseconds']}`;
      if (once(id)) yield { id, kind: 'listen', day, text: book, data: { ms }, ref: ref(at(ctx, 'audible')) };
    }
    for (const f of claims(ctx)) for (const r of csv(f)) {
      const time = Date.parse(r.OrderDocumentCreationDate), title = r.ItemTitle;
      if (!time || NA.test(title || '') || (r.OrderState && r.OrderState !== 'SUCCEEDED')) continue;
      if (once(`claim:${time}:${title}`)) yield { id: `claim:${time}:${title}`, kind: 'claim', time, text: title, ref: ref(f) };
    }
  },

  lines(records) {
    const out = [];
    const of = (kind) => records.filter((r) => r.kind === kind).sort((a, b) => (a.time || 0) - (b.time || 0));
    const searches = of('search');
    if (searches.length) {
      const parts = [];
      for (const where of ['shopping', 'Prime Video', 'Amazon Music']) {
        const rs = searches.filter((r) => r.data.where === where);
        const mine = longest(rs.filter((r) => !r.data.child).map((r) => r.text)), kid = longest(rs.filter((r) => r.data.child).map((r) => r.text));
        const said = [...(mine.length ? [some(mine, 6, (q) => `"${q}"`)] : []), ...(kid.length ? [`on the child profile: ${some(kid, 4, (q) => `"${q}"`)}`] : [])];
        if (said.length) parts.push(`${where}: ${said.join('; ')}`);
      }
      if (parts.length) out.push({ label: 'Amazon searches', text: parts.join(' | '), ref: { file: searches[0].ref.file } });
    }
    const pages = of('page');
    if (pages.length) {
      const names = [...new Set(pages.map((r) => r.text))];
      out.push({ label: 'Amazon product pages', text: `${names.length === 1 ? '1 product' : `${names.length} products`} looked at — ${some(names, 4, (n) => cut(n))}`, ref: { file: pages[0].ref.file } });
    }
    const wl = of('watchlist');
    if (wl.length) out.push({ label: 'Prime Video watchlist', text: `added ${some(wl.map((r) => r.text), 8)}`, ref: { file: wl[0].ref.file } });
    const heard = of('listen');
    if (heard.length) {
      const books = new Map();
      for (const r of heard) books.set(r.text, (books.get(r.text) || 0) + r.data.ms);
      out.push({ label: 'Audible', text: [...books].map(([b, ms]) => `${cut(b, 90)} (${span(ms)})`).join('; '), ref: { file: heard[0].ref.file } });
    }
    const got = of('claim');
    if (got.length) out.push({ label: 'Prime Gaming', text: `claimed ${some(got.map((r) => r.text), 8)}`, ref: { file: got[0].ref.file } });
    return out;
  },
};
