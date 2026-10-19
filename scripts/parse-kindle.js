#!/usr/bin/env node
// Parse Kindle reading sessions, completed titles, and Audible purchases
// into daily timeline entries.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const KINDLE_DIR = path.join(RAW, 'amazon/extracted/Kindle');
const AUDIBLE_DIR = path.join(RAW, 'amazon/extracted/Audible');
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
  let headers = null, i = 0;
  const len = text.length;
  function readField() {
    if (i >= len) return '';
    if (text[i] === '"') {
      i++;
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

function fmtDuration(ms) {
  const totalMin = Math.round(ms / 60000);
  if (totalMin < 1) return '<1m';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function titleList(titles, max = 3) {
  const unique = [...new Set(titles)];
  if (unique.length <= max) return unique.map(t => `"${t}"`).join(', ');
  return unique.slice(0, max).map(t => `"${t}"`).join(', ') + ` + ${unique.length - max} more`;
}

function truncate(s, n = 60) {
  if (!s || s.length <= n) return s;
  return s.slice(0, n).replace(/\s\S*$/, '') + '…';
}

function main() {
  const byDate = {};
  function add(date, line) {
    if (!date) return;
    if (!byDate[date]) byDate[date] = [];
    byDate[date].push(line);
  }

  // ── Kindle reading sessions ───────────────────────────────────────────────
  const sessions = parseCSV(
    fs.readFileSync(path.join(KINDLE_DIR, 'reading-sessions.csv'), 'utf8').replace(/\r/g, '')
  );

  // Group by date: sum ms per book, track all books read
  const sessionsByDate = {};
  for (const s of sessions) {
    const date = (s.start_time || '').slice(0, 10);
    if (!date) continue;
    const rawTitle = s.product_name || '';
    if (!rawTitle || rawTitle === 'Not Available') continue;
    const title = truncate(rawTitle, 60);
    const ms = parseInt(s.total_reading_milliseconds) || 0;
    if (!sessionsByDate[date]) sessionsByDate[date] = {};
    sessionsByDate[date][title] = (sessionsByDate[date][title] || 0) + ms;
  }

  for (const [date, bookMs] of Object.entries(sessionsByDate)) {
    const totalMs = Object.values(bookMs).reduce((a, b) => a + b, 0);
    // Sort books by time spent, show top ones
    const sorted = Object.entries(bookMs).sort((a, b) => b[1] - a[1]);
    const topTitles = sorted.slice(0, 3).map(([t]) => t);
    const extra = sorted.length > 3 ? ` + ${sorted.length - 3} more` : '';
    const titleStr = topTitles.map(t => `"${t}"`).join(', ') + extra;
    add(date, `- **Kindle**: ${fmtDuration(totalMs)} reading — ${titleStr} — *Source: _raw/amazon/extracted/Kindle/reading-sessions.csv*`);
  }

  // ── Kindle completed books ────────────────────────────────────────────────
  const completed = parseCSV(
    fs.readFileSync(path.join(KINDLE_DIR, 'titles-completed.csv'), 'utf8').replace(/\r/g, '')
  );

  for (const c of completed) {
    // asin_date_and_content_type format: ASIN_YYYY-MM-DD_TYPE
    const m = (c.asin_date_and_content_type || '').match(/_(\d{4}-\d{2}-\d{2})_/);
    if (!m) continue;
    const date = m[1];
    const title = truncate(c.product_name || 'Unknown', 70);
    add(date, `- **Kindle**: finished "${title}" — *Source: _raw/amazon/extracted/Kindle/titles-completed.csv*`);
  }

  // ── Audible purchase history ──────────────────────────────────────────────
  const audiblePurchases = parseCSV(
    fs.readFileSync(path.join(AUDIBLE_DIR, 'purchase-history.csv'), 'utf8').replace(/^﻿/, '').replace(/\r/g, '')
  );

  // Load library for narrator/length lookup
  const audibleLib = parseCSV(
    fs.readFileSync(path.join(AUDIBLE_DIR, 'library.csv'), 'utf8').replace(/\r/g, '')
  );
  const libByAsin = {};
  for (const item of audibleLib) libByAsin[item.ASIN] = item;

  for (const p of audiblePurchases) {
    const date = (p['Order Place Date'] || '').trim();
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const title = truncate(p['Product Name'] || 'Unknown', 70);
    const lib = libByAsin[p.ASIN];
    const narrator = lib?.audiobook_narrator && lib.audiobook_narrator !== 'Not Available'
      ? `, narrated by ${lib.audiobook_narrator}` : '';
    const duration = lib?.length_in_minutes && lib.length_in_minutes !== 'Not Available'
      ? ` (${fmtDuration(parseInt(lib.length_in_minutes) * 60000)})` : '';
    add(date, `- **Audible**: purchased "${title}"${duration}${narrator} — *Source: _raw/amazon/extracted/Audible/purchase-history.csv*`);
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

  console.log(`Reading sessions: ${sessions.length} across ${Object.keys(sessionsByDate).length} days`);
  console.log(`Completed books: ${completed.length}`);
  console.log(`Audible purchases: ${audiblePurchases.length}`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

main();
