#!/usr/bin/env node
// Parse Amazon Alexa NLU Intent data into daily timeline entries.
// Source: Additional Data/Alexa_1/Alexa/NLU/Intent-1.csv (extracted from zip 2)

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const ALEXA_CSV = path.join(RAW, 'amazon/extracted/Alexa/Intent-1.csv');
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

// Utterances that are pure device control — not worth surfacing as queries
const CONTROL_RE = /^(computer\s+)?(off|stop|pause|resume|cancel|mute|unmute|play music|music (off|on|stop)|volume \d+|timer off|is it (off|on)|how much longer( on timer)?|shuffle my liked songs|next( song)?|previous( song)?|louder|softer|quieter)\s*$/i;

// Timer-setting patterns: "two minutes", "12 minutes", "start a 5 minute timer", etc.
const TIMER_RE = /^(computer\s+)?(start a\s+)?(\w+ )+minutes?( timer( i guess)?)?$/i;

function isNoise(utterance) {
  const u = utterance.trim().toLowerCase();
  if (u.length < 4) return true;
  if (CONTROL_RE.test(u)) return true;
  if (TIMER_RE.test(u) && u.length < 35) return true;
  return false;
}

function cleanUtterance(u) {
  // Strip leading "computer " wake word variant
  return u.replace(/^computer\s+/i, '').trim();
}

function titleList(items, max = 3) {
  const unique = [...new Set(items.map(cleanUtterance))];
  if (unique.length <= max) return unique.map(u => `"${u}"`).join(', ');
  return unique.slice(0, max).map(u => `"${u}"`).join(', ') + ` (+ ${unique.length - max} more)`;
}

function main() {
  const text = fs.readFileSync(ALEXA_CSV, 'utf8').replace(/﻿/, ''); // strip BOM
  const rows = parseCSV(text);

  // Group by UTC date
  const byDate = {};
  for (const row of rows) {
    const ts = row['Utterance Creation Date'];
    if (!ts) continue;
    const date = ts.slice(0, 10);
    if (!byDate[date]) byDate[date] = { total: 0, notable: [], calls: [], nonCallAll: [] };
    const utterance = row['Utterance text'] || '';
    const contact = row['Contact Name'] || '';
    byDate[date].total++;
    if (contact.trim()) {
      byDate[date].calls.push({ utterance, contact: contact.trim() });
    } else {
      byDate[date].nonCallAll.push(utterance);
      if (!isNoise(utterance)) byDate[date].notable.push(utterance);
    }
  }

  const lines = {};
  function add(date, line) {
    if (!lines[date]) lines[date] = [];
    lines[date].push(line);
  }

  const SOURCE = `*Source: _raw/amazon/extracted/Alexa/Intent-1.csv*`;

  for (const [date, { total, notable, calls, nonCallAll }] of Object.entries(byDate)) {
    // Call entries get their own line
    for (const { utterance, contact } of calls) {
      const names = contact.replace(/[\[\]]/g, '').split(',').map(s => s.trim()).filter(Boolean);
      const nameStr = [...new Set(names)].join(', ');
      add(date, `- **Alexa call**: ${cleanUtterance(utterance)} → ${nameStr} — ${SOURCE}`);
    }

    // Main query entry — excludes call utterances
    if (nonCallAll.length === 0) continue;
    const countStr = nonCallAll.length === 1 ? '1 voice query' : `${nonCallAll.length} voice queries`;
    if (notable.length > 0) {
      add(date, `- **Alexa**: ${countStr} — ${titleList(notable)} — ${SOURCE}`);
    } else {
      add(date, `- **Alexa**: ${countStr} — ${titleList(nonCallAll.slice(0, 3))} — ${SOURCE}`);
    }
  }

  let created = 0, updated = 0, skipped = 0;
  for (const [d, dayLines] of Object.entries(lines).sort()) {
    const filePath = path.join(TIMELINE_DIR, `${d}.md`);
    const result = appendLines(filePath, d, dayLines);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
  }

  console.log(`Rows: ${rows.length}, Days: ${Object.keys(byDate).length}`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

main();
