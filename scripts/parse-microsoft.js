#!/usr/bin/env node
// Parse the Microsoft privacy-dashboard export (account.microsoft.com/privacy → Download your data)
// into daily timeline entries.
//   ProductAndServiceUsage.csv — one row per app per day (Xbox and Windows): games and streaming apps
//   BrowsingHistory.csv        — Edge/Bing browsing (only a handful of rows in the 2026-10 export)
// Unzip the export into _raw/microsoft/extracted/ first.

const fs = require('fs');
const path = require('path');
const { maskPII } = require('./lib/pii');
const { DATA } = require('./lib/paths');

// _raw/ is gitignored, so from a worktree look upward for it
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const RAW = findRaw();
const DIR = path.join(RAW, 'microsoft', 'extracted');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_USAGE = '_raw/microsoft/extracted/ProductAndServiceUsage.csv';
const SRC_BROWSING = '_raw/microsoft/extracted/BrowsingHistory.csv';

// System screens, launchers and utilities: not activities worth a timeline line.
const NOISE = new Set([
  'Home', 'Idlescreen', 'Windows Components', 'Settings', 'Microsoft Store', 'Store', 'Game bar',
  'OneDrive', 'Outbound', 'account.microsoft.com', 'APPLICATIONCLIPSERVICE.EXE', 'www.xbox.com',
  'Xbox Identity Provider', 'Xbox Assist', 'Network Troubleshooter', 'Office Shared Components',
  'Microsoft Rewards on Xbox', 'Microsoft Cortana and Windows Search', 'Bing', 'MSN Web',
  'Microsoft Edge', 'Xbox App on PC', 'Xbox 360 Dashboard', 'TV',
]);

function appendLines(filePath, dateStr, newLines) {
  if (!newLines.length) return 'noop';
  newLines = newLines.map(maskPII);
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const toAdd = newLines.filter(l => !existing.includes(l));
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

// Minimal CSV parser: quoted fields may contain commas and doubled quotes.
function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(f => f !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  return body.map(r => Object.fromEntries(header.map((h, i) => [h.replace(/^﻿/, '').trim(), (r[i] || '').trim()])));
}

// "10/04/2026 00:00:00 +00:00" → "2026-10-04" (the export's day boundaries are UTC, like the daily files)
function isoDate(s) {
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
}

// Strip zero-width characters and trademark signs so the same app dedupes.
const clean = s => s.replace(/[​-‍﻿]/g, '').replace(/[™®]/g, '').replace(/\s+/g, ' ').trim();

const byDate = new Map();
let usageRows = 0;
const usageFile = path.join(DIR, 'ProductAndServiceUsage.csv');
if (fs.existsSync(usageFile)) {
  for (const r of parseCSV(fs.readFileSync(usageFile, 'utf8'))) {
    usageRows++;
    const d = isoDate(r.DateTime || '');
    const app = clean(r.AppName || '');
    if (!d || !app || NOISE.has(app)) continue;
    if (!byDate.has(d)) byDate.set(d, { apps: new Set(), searches: new Set() });
    byDate.get(d).apps.add(app);
  }
}

let browsingRows = 0;
const browsingFile = path.join(DIR, 'BrowsingHistory.csv');
if (fs.existsSync(browsingFile)) {
  for (const r of parseCSV(fs.readFileSync(browsingFile, 'utf8'))) {
    browsingRows++;
    const d = isoDate(r.DateTime || '');
    // SearchTerms is usually blank; fall back to the q= of a Bing search URL
    let q = '';
    try { const u = new URL(r.NavigatedToUrl || ''); if (/bing\.com$/.test(u.hostname)) q = u.searchParams.get('q') || ''; } catch (e) {}
    const term = clean(r.SearchTerms || q);
    if (!d || !term) continue;
    if (!byDate.has(d)) byDate.set(d, { apps: new Set(), searches: new Set() });
    byDate.get(d).searches.add(term.replace(/ - Search$/, ''));
  }
}

let created = 0, updated = 0, skipped = 0;
for (const [d, { apps, searches }] of [...byDate].sort()) {
  const lines = [];
  if (apps.size) lines.push(`- **Xbox / Windows apps**: ${[...apps].join(', ')} — *Source: ${SRC_USAGE}*`);
  if (searches.size) lines.push(`- **Bing (Edge)**: searched ${[...searches].map(s => `"${s}"`).join(', ')} — *Source: ${SRC_BROWSING}*`);
  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Usage rows: ${usageRows}; browsing rows: ${browsingRows}; dates with entries: ${byDate.size}`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
