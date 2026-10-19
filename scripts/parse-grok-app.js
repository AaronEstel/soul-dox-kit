#!/usr/bin/env node
// Parse Grok app export (xAI data export, separate from Twitter/X Grok export).
// Ingests: conversations + Imagine media_posts into timeline.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const GROK_DIR = path.join(RAW, 'Grok/extracted/ttl/30d/export_data');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = '_raw/Grok/extracted/ttl/30d/export_data';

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

function toDate(ts) {
  if (!ts) return null;
  // Handles "01/17/2026 19:57:47" and ISO "2026-01-17T19:57:47Z"
  if (ts.includes('/')) {
    const [datePart] = ts.split(' ');
    const [m, d, y] = datePart.split('/');
    return `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;
  }
  return ts.slice(0, 10);
}

function truncate(text, max = 160) {
  if (!text || text.length <= max) return text;
  return text.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

function getMessage(response) {
  const r = response.response;
  if (!r) return null;
  const msg = r.message;
  if (!msg) return null;
  if (typeof msg === 'string') return msg;
  if (msg.text) return msg.text;
  return null;
}

function main() {
  // Find the backend JSON
  const uuidDir = fs.readdirSync(GROK_DIR).find(d => fs.statSync(path.join(GROK_DIR, d)).isDirectory());
  const backendPath = path.join(GROK_DIR, uuidDir, 'prod-grok-backend.json');
  const data = JSON.parse(fs.readFileSync(backendPath, 'utf8'));

  const byDate = {};
  function add(date, line) {
    if (!date) return;
    if (!byDate[date]) byDate[date] = [];
    byDate[date].push(line);
  }

  // ── Conversations ─────────────────────────────────────────────────────────
  let convCount = 0;
  for (const entry of (data.conversations || [])) {
    const c = entry.conversation;
    const date = toDate(c.create_time);
    if (!date) continue;

    const title = c.title || 'Untitled';

    // Extract first user message for context
    const firstHuman = entry.responses?.find(r => r.response?.sender === 'human');
    const firstMsg = firstHuman ? getMessage(firstHuman) : null;
    const topic = truncate(firstMsg || title, 120);

    // Count any generated images referenced in assistant messages
    let imgCount = 0;
    for (const r of (entry.responses || [])) {
      const msg = getMessage(r) || '';
      const matches = msg.match(/generated_image_card/g);
      if (matches) imgCount += matches.length;
    }

    const imgNote = imgCount ? ` — generated ${imgCount} image(s)` : '';
    add(date, `- **Grok** (app): "${truncate(title, 80)}"${imgNote} — "${topic}" — *Source: ${SRC}/${uuidDir}/prod-grok-backend.json \`${c.id}\`*`);
    convCount++;
  }

  // ── Imagine media_posts ───────────────────────────────────────────────────
  // Group by date — too many to list individually
  const imagineByDate = {};
  for (const post of (data.media_posts || [])) {
    const date = toDate(post.create_time);
    if (!date) continue;
    if (!imagineByDate[date]) imagineByDate[date] = 0;
    imagineByDate[date]++;
  }
  for (const [date, count] of Object.entries(imagineByDate)) {
    add(date, `- **Grok Imagine**: generated ${count} image(s) — *Source: ${SRC}/${uuidDir}/prod-grok-backend.json*`);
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

  console.log(`Conversations: ${convCount}, Imagine post days: ${Object.keys(imagineByDate).length} (${data.media_posts?.length || 0} total posts)`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

main();
