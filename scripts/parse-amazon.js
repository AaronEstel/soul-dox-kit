#!/usr/bin/env node
// Parse Amazon data export into daily timeline entries.
// Sources: Order History, Prime Video Viewing History, Digital Content Orders,
//          Digital Borrowed Items (Kindle Unlimited), Prime Video Purchases & Rentals.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const AMAZON_DIR = path.join(RAW, 'amazon/extracted');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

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

// RFC 4180 CSV parser
function parseCSV(text) {
  const rows = [];
  let headers = null;
  let i = 0;
  const len = text.length;

  function readField() {
    if (i >= len) return '';
    if (text[i] === '"') {
      i++; // opening quote
      let val = '';
      while (i < len) {
        if (text[i] === '"' && text[i + 1] === '"') { val += '"'; i += 2; }
        else if (text[i] === '"') { i++; break; }
        else val += text[i++];
      }
      return val;
    }
    let val = '';
    while (i < len && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') val += text[i++];
    return val.trim();
  }

  while (i < len) {
    const fields = [];
    while (i < len && text[i] !== '\n' && text[i] !== '\r') {
      fields.push(readField());
      if (i < len && text[i] === ',') i++;
    }
    while (i < len && (text[i] === '\n' || text[i] === '\r')) i++;
    if (!fields.length || (fields.length === 1 && fields[0] === '')) continue;
    if (!headers) { headers = fields; continue; }
    const row = {};
    headers.forEach((h, idx) => row[h] = fields[idx] ?? '');
    rows.push(row);
  }
  return rows;
}

function toDate(ts) {
  if (!ts) return null;
  return ts.slice(0, 10);
}

function truncate(s, max = 60) {
  if (!s || s.length <= max) return s;
  return s.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

function titleList(titles, max = 3) {
  const unique = [...new Set(titles)];
  if (unique.length <= max) return unique.map(t => truncate(t, 50)).join(', ');
  return unique.slice(0, max).map(t => truncate(t, 50)).join(', ') + ` + ${unique.length - max} more`;
}

function main() {
  const byDate = {};
  function add(date, line) {
    if (!date) return;
    if (!byDate[date]) byDate[date] = [];
    byDate[date].push(line);
  }

  // ── Order History ─────────────────────────────────────────────────────────
  const ordersPath = path.join(AMAZON_DIR, 'Your Amazon Orders/Order History.csv');
  const orders = parseCSV(fs.readFileSync(ordersPath, 'utf8'));

  // Group line items by order (Order ID + date), then by date
  const ordersByDate = {};
  for (const row of orders) {
    const date = toDate(row['Order Date']);
    if (!date) continue;
    const status = row['Order Status'] || '';
    if (status === 'Cancelled') continue;
    const orderId = row['Order ID'];
    const key = `${date}::${orderId}`;
    if (!ordersByDate[key]) ordersByDate[key] = { date, orderId, items: [], total: null };
    const name = row['Product Name'];
    if (name) ordersByDate[key].items.push(name);
    if (row['Total Amount'] && !ordersByDate[key].total) ordersByDate[key].total = row['Total Amount'];
  }

  // Collapse to date → orders
  const orderDateMap = {};
  for (const { date, items, total } of Object.values(ordersByDate)) {
    if (!orderDateMap[date]) orderDateMap[date] = [];
    orderDateMap[date].push({ items, total });
  }

  for (const [date, dayOrders] of Object.entries(orderDateMap)) {
    const allItems = dayOrders.flatMap(o => o.items);
    const totalSpent = dayOrders.reduce((s, o) => s + (parseFloat(o.total) || 0), 0);
    const countStr = dayOrders.length === 1 ? '1 order' : `${dayOrders.length} orders`;
    const spentStr = totalSpent > 0 ? ` ($${totalSpent.toFixed(2)})` : '';
    const itemStr = titleList(allItems, 3);
    add(date, `- **Amazon order**: ${countStr}${spentStr} — ${itemStr} — *Source: _raw/amazon/extracted/Your Amazon Orders/Order History.csv*`);
  }

  // ── Prime Video Viewing History ───────────────────────────────────────────
  const pvPath = path.join(AMAZON_DIR, 'Your Prime Video Viewing Activity/Viewing History.csv');
  const viewings = parseCSV(fs.readFileSync(pvPath, 'utf8'));

  const MIN_SECONDS = 60; // ignore sessions under 1 minute

  const pvByDate = {};
  for (const row of viewings) {
    const secs = parseFloat(row['Seconds Viewed']) || 0;
    if (secs < MIN_SECONDS) continue;
    const date = toDate(row['Playback Start Datetime (UTC)']);
    if (!date) continue;
    const title = row['Title'];
    if (!title) continue;
    const isChild = row['Profile Type'] === '"CHILD"' || row['Profile Type'] === 'CHILD';
    if (!pvByDate[date]) pvByDate[date] = { adult: [], child: [] };
    if (isChild) pvByDate[date].child.push(title);
    else pvByDate[date].adult.push(title);
  }

  for (const [date, { adult, child }] of Object.entries(pvByDate)) {
    const parts = [];
    if (adult.length) parts.push(titleList(adult));
    if (child.length) {
      const childStr = child.length === 1 ? `toddler: ${truncate(child[0], 40)}` : `toddler: ${child.length} shows`;
      parts.push(childStr);
    }
    const totalCount = new Set([...adult, ...child]).size;
    const countNote = totalCount > 1 ? `${totalCount} titles` : '1 title';
    add(date, `- **Prime Video**: ${countNote} — ${parts.join(' | ')} — *Source: _raw/amazon/extracted/Your Prime Video Viewing Activity/Viewing History.csv*`);
  }

  // ── Digital Content Orders ────────────────────────────────────────────────
  const digitalOrdersPath = path.join(AMAZON_DIR, 'Your Amazon Orders/Digital Content Orders.csv');
  if (fs.existsSync(digitalOrdersPath)) {
    const digitalOrders = parseCSV(fs.readFileSync(digitalOrdersPath, 'utf8'));

    // Subscription product names to group separately
    const SUBSCRIPTION_PATTERNS = [
      /kindle unlimited/i, /prime video/i, /paramount\+/i, /\bmax\b/i,
      /showtime/i, /amazon music/i, /audible/i, /alc plan/i,
    ];
    const isSubscription = name => SUBSCRIPTION_PATTERNS.some(p => p.test(name));

    // Dedupe: one row per (Order ID + Product Name), keep Price Amount rows only
    const seen = new Set();
    const doByDate = {};
    for (const row of digitalOrders) {
      if (row['Component Type'] !== 'Price Amount') continue;
      const price = parseFloat(row['Price']) || 0;
      if (price === 0) continue;
      const key = row['Order ID'] + '::' + row['Product Name'];
      if (seen.has(key)) continue;
      seen.add(key);
      const date = toDate(row['Order Date']);
      if (!date) continue;
      if (!doByDate[date]) doByDate[date] = { purchases: [], subscriptions: [] };
      const name = row['Product Name'];
      if (isSubscription(name)) doByDate[date].subscriptions.push({ name, price });
      else doByDate[date].purchases.push({ name, price });
    }

    for (const [date, { purchases, subscriptions }] of Object.entries(doByDate)) {
      if (purchases.length) {
        const total = purchases.reduce((s, p) => s + p.price, 0);
        const titles = titleList(purchases.map(p => p.name));
        add(date, `- **Amazon digital purchase**: ${titles} ($${total.toFixed(2)}) — *Source: _raw/amazon/extracted/Your Amazon Orders/Digital Content Orders.csv*`);
      }
      if (subscriptions.length) {
        const names = [...new Set(subscriptions.map(s => s.name))].join(', ');
        const total = subscriptions.reduce((s, p) => s + p.price, 0);
        add(date, `- **Amazon subscription payment**: ${names} ($${total.toFixed(2)}) — *Source: _raw/amazon/extracted/Your Amazon Orders/Digital Content Orders.csv*`);
      }
    }
    console.log(`Digital orders: ${seen.size} items across ${Object.keys(doByDate).length} days`);
  }

  // ── Kindle Unlimited Borrows ───────────────────────────────────────────────
  const borrowsPath = path.join(AMAZON_DIR, 'Your Amazon Orders/Digital Borrowed Items.csv');
  if (fs.existsSync(borrowsPath)) {
    const borrows = parseCSV(fs.readFileSync(borrowsPath, 'utf8'));
    const borrowByDate = {};
    for (const row of borrows) {
      const date = toDate(row['Loan Creation Date']);
      if (!date) continue;
      const title = row['Product Name'];
      const author = row['Author'] && row['Author'] !== 'Not Available' ? row['Author'] : null;
      const label = author ? `${title} (${author})` : title;
      if (!borrowByDate[date]) borrowByDate[date] = [];
      borrowByDate[date].push(label);
    }
    for (const [date, titles] of Object.entries(borrowByDate)) {
      add(date, `- **Kindle Unlimited borrow**: ${titleList(titles, 3)} — *Source: _raw/amazon/extracted/Your Amazon Orders/Digital Borrowed Items.csv*`);
    }
    console.log(`KU borrows: ${borrows.length} items across ${Object.keys(borrowByDate).length} days`);
  }

  // ── Prime Video Purchases & Rentals ───────────────────────────────────────
  const pvPurchasesPath = path.join(AMAZON_DIR, 'Your Prime Video Library & Purchases/Purchases and Rentals.csv');
  if (fs.existsSync(pvPurchasesPath)) {
    const pvPurchases = parseCSV(fs.readFileSync(pvPurchasesPath, 'utf8'));
    const pvpByDate = {};
    for (const row of pvPurchases) {
      const date = toDate(row['Origin Time']);
      if (!date) continue;
      const title = row['Title']?.replace(/^"|"$/g, ''); // strip surrounding quotes
      if (!title) continue;
      const type = row['Offer Type'];
      if (!pvpByDate[date]) pvpByDate[date] = { rentals: [], purchases: [] };
      if (type === 'RENTAL') pvpByDate[date].rentals.push(title);
      else pvpByDate[date].purchases.push(title);
    }
    for (const [date, { rentals, purchases }] of Object.entries(pvpByDate)) {
      if (rentals.length) add(date, `- **Prime Video rental**: ${titleList(rentals)} — *Source: _raw/amazon/extracted/Your Prime Video Library & Purchases/Purchases and Rentals.csv*`);
      if (purchases.length) add(date, `- **Prime Video purchase**: ${titleList(purchases)} — *Source: _raw/amazon/extracted/Your Prime Video Library & Purchases/Purchases and Rentals.csv*`);
    }
    console.log(`PV purchases/rentals: ${pvPurchases.length} items across ${Object.keys(pvpByDate).length} days`);
  }

  // ── Write timeline ────────────────────────────────────────────────────────
  let created = 0, updated = 0, skipped = 0;
  for (const [d, lines] of Object.entries(byDate).sort()) {
    const filePath = path.join(TIMELINE_DIR, `${d}.md`);
    const result = appendLines(filePath, d, lines);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
  }

  const orderDays = Object.keys(orderDateMap).length;
  const pvDays = Object.keys(pvByDate).length;
  console.log(`Orders: ${Object.keys(ordersByDate).length} orders across ${orderDays} days`);
  console.log(`Prime Video: ${viewings.length} sessions across ${pvDays} days`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

main();
