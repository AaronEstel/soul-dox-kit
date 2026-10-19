#!/usr/bin/env node
// Parse Google Play Store exports into daily timeline entries.
// Sources: Installs.json, Purchase History.json, Movies Watchlist.json

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const PS_DIR = path.join(RAW, 'google/extracted/Takeout/Google Play Store');
const MOV_DIR = path.join(RAW, 'google/extracted/Takeout/Google Play Movies & TV');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_BASE = '_raw/google/extracted/Takeout/Google Play Store';

function appendLines(filePath, dateStr, newLines) {
  if (!newLines.length) return 'noop';
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const toAdd = newLines.map(maskPII).filter(l => !existing.includes(l));
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

function isoToDate(s) {
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

const byDate = {};
function add(date, line) {
  if (!date) return;
  if (!byDate[date]) byDate[date] = [];
  byDate[date].push(line);
}

// -----------------------------------------------------------------------
// App installs
// -----------------------------------------------------------------------
const installs = JSON.parse(fs.readFileSync(path.join(PS_DIR, 'Installs.json'), 'utf8'));
let installCount = 0;
const installsByDate = {};
for (const { install } of installs) {
  const date = isoToDate(install.firstInstallationTime);
  const title = install.doc?.title;
  if (!date || !title) continue;
  if (!installsByDate[date]) installsByDate[date] = [];
  installsByDate[date].push(title);
  installCount++;
}
for (const [date, titles] of Object.entries(installsByDate)) {
  const show = titles.slice(0, 5).map(t => `"${t}"`).join(', ');
  const more = titles.length > 5 ? ` (+${titles.length - 5} more)` : '';
  add(date, `- **Google Play (install)**: ${titles.length} app${titles.length > 1 ? 's' : ''} installed — ${show}${more} — *Source: ${SRC_BASE}/Installs.json*`);
}

// -----------------------------------------------------------------------
// Purchases (subscriptions, in-app, one-time)
// -----------------------------------------------------------------------
const purchases = JSON.parse(fs.readFileSync(path.join(PS_DIR, 'Purchase History.json'), 'utf8'));
let purchaseCount = 0;
const purchasesByDate = {};
for (const { purchaseHistory: p } of purchases) {
  const date = isoToDate(p?.purchaseTime);
  const title = p?.doc?.title;
  if (!date || !title) continue;
  const price = p.invoicePrice || '';
  if (!purchasesByDate[date]) purchasesByDate[date] = [];
  purchasesByDate[date].push(price ? `${title} (${price})` : title);
  purchaseCount++;
}
for (const [date, items] of Object.entries(purchasesByDate)) {
  const show = items.slice(0, 3).map(t => `"${t}"`).join(', ');
  const more = items.length > 3 ? ` (+${items.length - 3} more)` : '';
  add(date, `- **Google Play (purchase)**: ${show}${more} — *Source: ${SRC_BASE}/Purchase History.json*`);
}

// -----------------------------------------------------------------------
// Movies watchlist
// -----------------------------------------------------------------------
const watchlistFile = path.join(MOV_DIR, 'Watchlist.json');
if (fs.existsSync(watchlistFile)) {
  const wl = JSON.parse(fs.readFileSync(watchlistFile, 'utf8'));
  for (const item of wl.items || []) {
    const date = isoToDate(item.added_time);
    const title = item.title;
    if (!date || !title) continue;
    add(date, `- **Google Play Movies (watchlist)**: added "${title}" — *Source: _raw/google/extracted/Takeout/Google Play Movies & TV/Watchlist.json*`);
  }
}

// -----------------------------------------------------------------------
// Write timeline
// -----------------------------------------------------------------------
let created = 0, updated = 0, skipped = 0;
for (const [date, lines] of Object.entries(byDate).sort()) {
  const result = appendLines(path.join(TIMELINE_DIR, `${date}.md`), date, lines);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Installs: ${installCount} across ${Object.keys(installsByDate).length} dates`);
console.log(`Purchases: ${purchaseCount} across ${Object.keys(purchasesByDate).length} dates`);
console.log(`Dates total: ${Object.keys(byDate).length}`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
