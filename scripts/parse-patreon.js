#!/usr/bin/env node
// Parse Patreon export into daily timeline entries.
// Ingests: campaign memberships (subscription start/end), comments.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const config = require('./lib/config');
const { DATA, RAW } = require('./lib/paths');

const PATREON_DIR = path.join(RAW, 'Patreon/extracted');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

// Pledges the export leaves unnamed, by their start date: { 'YYYY-MM-DD': { name, work } } (config.patreon.creatorsByDate).
const CREATOR_MAP = config.patreon.creatorsByDate;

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

// RFC 4180 CSV parser — handles quoted fields with embedded newlines and escaped quotes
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

function toDateStr(ts) {
  if (!ts || ts === 'None') return null;
  return ts.slice(0, 10);
}

function fmtAmount(cents, currency = 'USD') {
  if (!cents || cents === 'None') return null;
  const dollars = (parseInt(cents) / 100).toFixed(0);
  return currency === 'USD' ? `$${dollars}` : `${dollars} ${currency}`;
}

function main() {
  const byDate = {};
  function add(date, line) {
    if (!date) return;
    if (!byDate[date]) byDate[date] = [];
    byDate[date].push(line);
  }

  // ── Campaign memberships ──────────────────────────────────────────────────
  const memberships = parseCSV(
    fs.readFileSync(path.join(PATREON_DIR, 'Creators Supported and Details of Support/Campaign Memberships.csv'), 'utf8')
  );
  for (const m of memberships) {
    const startDate = toDateStr(m.pledge_relationship_start);
    if (!startDate) continue;
    const endDate = toDateStr(m.pledge_relationship_end);
    const isActive = m.patron_status === 'MemberPatronStatus.ACTIVE_PATRON';
    const isFree = m.is_free_member === 'True';
    const amount = isFree ? 'free' : fmtAmount(m.pledge_amount_cents, m.currency_code);
    const lifetime = fmtAmount(m.lifetime_support_cents, m.currency_code);
    const creator = CREATOR_MAP[startDate];
    const creatorStr = creator ? `${creator.name} (${creator.work})` : 'creator';
    const amountStr = amount ? ` at ${amount}/month` : '';

    add(startDate, `- **Patreon**: started supporting ${creatorStr}${amountStr} — *Source: _raw/Patreon/extracted/Creators Supported and Details of Support/Campaign Memberships.csv*`);

    if (endDate) {
      add(endDate, `- **Patreon**: ended support for ${creatorStr} (lifetime: ${lifetime || '?'}) — *Source: _raw/Patreon/extracted/Creators Supported and Details of Support/Campaign Memberships.csv*`);
    }
  }

  // ── Comments ─────────────────────────────────────────────────────────────
  const comments = parseCSV(
    fs.readFileSync(path.join(PATREON_DIR, 'Comments/Your Comments.csv'), 'utf8')
  );
  // Group by date — create one entry per day listing all comments
  const commentsByDate = {};
  for (const c of comments) {
    if (c.DeletedAt && c.DeletedAt !== 'None') continue;
    const date = toDateStr(c.Created);
    if (!date) continue;
    const text = c.Comment.replace(/\n+/g, ' ').slice(0, 200);
    if (!commentsByDate[date]) commentsByDate[date] = [];
    commentsByDate[date].push(text);
  }
  for (const [date, texts] of Object.entries(commentsByDate)) {
    if (texts.length === 1) {
      add(date, `- **Patreon comment** (Daily Grind): "${texts[0]}" — *Source: _raw/Patreon/extracted/Comments/Your Comments.csv*`);
    } else {
      add(date, `- **Patreon** (Daily Grind): ${texts.length} comments — "${texts[0].slice(0, 120)}…" — *Source: _raw/Patreon/extracted/Comments/Your Comments.csv*`);
    }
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

  console.log(`Memberships: ${memberships.length}, comment days: ${Object.keys(commentsByDate).length}`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

main();
