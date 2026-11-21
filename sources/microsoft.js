// The Microsoft privacy-dashboard export (account.microsoft.com/privacy → Download your data), unzipped into
// _raw/microsoft/extracted/: ProductAndServiceUsage.csv (one row per app per day, Xbox and Windows) and
// BrowsingHistory.csv (Edge and Bing). Timeline: a line a day naming the apps used, less system screens and
// launchers, and one for Bing searches.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'microsoft', 'extracted');
const NOISE = new Set([
  'Home', 'Idlescreen', 'Windows Components', 'Settings', 'Microsoft Store', 'Store', 'Game bar',
  'OneDrive', 'Outbound', 'account.microsoft.com', 'APPLICATIONCLIPSERVICE.EXE', 'www.xbox.com',
  'Xbox Identity Provider', 'Xbox Assist', 'Network Troubleshooter', 'Office Shared Components',
  'Microsoft Rewards on Xbox', 'Microsoft Cortana and Windows Search', 'Bing', 'MSN Web',
  'Microsoft Edge', 'Xbox App on PC', 'Xbox 360 Dashboard', 'TV',
]);
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); field = ''; if (row.some((f) => f !== '')) rows.push(row); row = []; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.replace(/^﻿/, '').trim(), (r[i] || '').trim()])));
}
// "10/04/2026 00:00:00 +00:00" -> "2026-10-04" (UTC day boundaries, like the daily files)
const dayOf = (s) => { const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
// zero-width characters and trademark signs out, so the same app is the same name
const clean = (s) => s.replace(/[​-‍﻿]/g, '').replace(/[™®]/g, '').replace(/\s+/g, ' ').trim();

module.exports = {
  id: 'microsoft',
  name: 'Microsoft (Xbox and Windows usage, Bing)',
  describe: 'account.microsoft.com/privacy → Download your data; unzip into _raw/microsoft/extracted/',
  folder: 'microsoft/extracted',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const usage = path.join(dir(ctx), 'ProductAndServiceUsage.csv');
    if (fs.existsSync(usage)) {
      for (const [i, r] of parseCsv(fs.readFileSync(usage, 'utf8')).entries()) {
        const day = dayOf(r.DateTime || ''), app = clean(r.AppName || '');
        if (day && app && !NOISE.has(app)) yield { id: `usage:${i}`, kind: 'app', day, text: app, ref: { file: ctx.rel(usage) } };
      }
    }
    const browsing = path.join(dir(ctx), 'BrowsingHistory.csv');
    if (fs.existsSync(browsing)) {
      for (const [i, r] of parseCsv(fs.readFileSync(browsing, 'utf8')).entries()) {
        const day = dayOf(r.DateTime || '');
        let q = '';
        try { const u = new URL(r.NavigatedToUrl || ''); if (/bing\.com$/.test(u.hostname)) q = u.searchParams.get('q') || ''; } catch { /* not a URL */ }
        const term = clean(r.SearchTerms || q);   // SearchTerms is usually blank; a Bing search URL's q= stands in
        if (day && term) yield { id: `search:${i}`, kind: 'search', day, text: term.replace(/ - Search$/, ''), ref: { file: ctx.rel(browsing) } };
      }
    }
  },

  lines(records) {
    const out = [];
    const apps = [...new Set(records.filter((r) => r.kind === 'app').map((r) => r.text))];
    if (apps.length) out.push({ label: 'Xbox / Windows apps', text: apps.join(', '), ref: records.find((r) => r.kind === 'app').ref });
    const qs = [...new Set(records.filter((r) => r.kind === 'search').map((r) => r.text))];
    if (qs.length) out.push({ label: 'Bing (Edge)', text: `searched ${qs.map((s) => `"${s}"`).join(', ')}`, ref: records.find((r) => r.kind === 'search').ref });
    return out;
  },
};
