// Google Play, from Google Takeout (_raw/google/extracted/Takeout/): Google Play Store/Installs.json and Purchase
// History.json, and Google Play Movies & TV/Watchlist.json. Timeline: a line a day for installs and for purchases,
// and one per movie added to the watchlist.

const fs = require('fs');
const path = require('path');

const T = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout');

module.exports = {
  id: 'google-play',
  name: 'Google Play',
  describe: 'Google Takeout → Google Play Store, Google Play Movies & TV; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout',
  detect: (ctx) => fs.existsSync(path.join(T(ctx), 'Google Play Store')),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const json = (rel) => { const f = path.join(T(ctx), rel); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
    const ref = (rel) => ({ file: ctx.rel(path.join(T(ctx), rel)) });
    const I = 'Google Play Store/Installs.json', P = 'Google Play Store/Purchase History.json', W = 'Google Play Movies & TV/Watchlist.json';
    for (const [i, { install: a }] of (json(I) || []).entries()) {
      const ms = Date.parse(a?.firstInstallationTime || '');
      if (Number.isFinite(ms) && a.doc?.title) yield { id: `install:${i}`, kind: 'install', time: ms, text: a.doc.title, ref: ref(I) };
    }
    for (const [i, { purchaseHistory: p }] of (json(P) || []).entries()) {
      const ms = Date.parse(p?.purchaseTime || '');
      if (Number.isFinite(ms) && p.doc?.title) yield { id: `purchase:${i}`, kind: 'purchase', time: ms, text: p.invoicePrice ? `${p.doc.title} (${p.invoicePrice})` : p.doc.title, ref: ref(P) };
    }
    for (const [i, it] of ((json(W) || {}).items || []).entries()) {
      const ms = Date.parse(it.added_time || '');
      if (Number.isFinite(ms) && it.title) yield { id: `watch:${i}`, kind: 'watchlist', time: ms, text: it.title, ref: ref(W) };
    }
  },

  lines(records) {
    const out = [];
    const installs = records.filter((r) => r.kind === 'install').map((r) => r.text);
    if (installs.length) out.push({ label: 'Google Play (install)', text: `${installs.length} app${installs.length > 1 ? 's' : ''} installed — ${installs.slice(0, 5).map((t) => `"${t}"`).join(', ')}${installs.length > 5 ? ` (+${installs.length - 5} more)` : ''}`, ref: records.find((r) => r.kind === 'install').ref });
    const buys = records.filter((r) => r.kind === 'purchase').map((r) => r.text);
    if (buys.length) out.push({ label: 'Google Play (purchase)', text: `${buys.slice(0, 3).map((t) => `"${t}"`).join(', ')}${buys.length > 3 ? ` (+${buys.length - 3} more)` : ''}`, ref: records.find((r) => r.kind === 'purchase').ref });
    for (const r of records.filter((r) => r.kind === 'watchlist')) out.push({ label: 'Google Play Movies (watchlist)', text: `added "${r.text}"`, ref: r.ref });
    return out;
  },
};
