#!/usr/bin/env node
// Parse DeviantArt data into daily timeline.
// Handles two sources:
//   1. Account export JSON (_raw/deviantart/<username>-data-export.json)
//   2. API fetch results (_raw/deviantart/api/gallery.json, favorites.json)

const fs   = require('fs');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');
const DA_USER = config.owner.handles.deviantart || '';

const DA_DIR       = path.join(RAW, 'deviantart');
const ACCOUNT_FILE = path.join(DA_DIR, `${DA_USER.toLowerCase()}-data-export.json`);
const API_DIR      = path.join(DA_DIR, 'api');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

function readDay(date) {
  const p = path.join(TIMELINE_DIR, `${date}.md`);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : `# ${date}\n\n## Events\n`;
}

function writeDay(date, content) {
  fs.writeFileSync(path.join(TIMELINE_DIR, `${date}.md`), content);
}

function hasLine(content, marker) {
  return content.includes(marker);
}

function appendEvent(content, line) {
  if (hasLine(content, line.trim().slice(0, 60))) return content;
  if (content.includes('## Events\n')) {
    return content.replace('## Events\n', `## Events\n${line}\n`);
  }
  return content + `\n## Events\n${line}\n`;
}

function tsToDate(ts) {
  return new Date(parseInt(ts) * 1000).toISOString().slice(0, 10);
}

const stats = { created: 0, updated: 0 };

// If `replacePrefix` is given and a line starting with it already exists,
// replace that line in place (keeps per-day summary lines current on re-run).
function writeEntry(date, line, replacePrefix) {
  const existed = fs.existsSync(path.join(TIMELINE_DIR, `${date}.md`));
  let content = readDay(date);
  const before = content;
  const lines = content.split('\n');
  const idx = replacePrefix ? lines.findIndex(l => l.startsWith(replacePrefix)) : -1;
  if (idx !== -1) {
    lines[idx] = line;
    content = lines.join('\n');
  } else {
    content = appendEvent(content, line);
  }
  if (content !== before) {
    writeDay(date, content);
    existed ? stats.updated++ : stats.created++;
  }
}

// ── 1. Account export (username change, etc.) ──

if (fs.existsSync(ACCOUNT_FILE)) {
  const data = JSON.parse(fs.readFileSync(ACCOUNT_FILE, 'utf8'));

  for (const prev of (data['Previous username'] || [])) {
    const date = prev.changed.slice(0, 10);
    writeEntry(date,
      `- **DeviantArt**: username changed from \`${prev.username}\` → \`${DA_USER}\` — *Source: _raw/deviantart/${DA_USER.toLowerCase()}-data-export.json*`
    );
  }
}

// ── 2. Gallery (own deviations) ──

const galleryFile = path.join(API_DIR, 'gallery.json');
if (fs.existsSync(galleryFile)) {
  const gallery = JSON.parse(fs.readFileSync(galleryFile, 'utf8'));

  // Group by date
  const byDate = {};
  for (const dev of gallery) {
    if (!dev.published_time || dev.is_deleted) continue;
    const date = tsToDate(dev.published_time);
    if (!byDate[date]) byDate[date] = [];
    byDate[date].push(dev);
  }

  for (const [date, devs] of Object.entries(byDate).sort()) {
    const n = devs.length;
    const sample = devs.slice(0, 3).map(d => `"${d.title}"`).join(', ');
    const more   = n > 3 ? ` +${n - 3} more` : '';
    const line   = `- **DeviantArt (${DA_USER})**: posted ${n} deviation${n !== 1 ? 's' : ''} — ${sample}${more} — *Source: DeviantArt API*`;
    writeEntry(date, line, `- **DeviantArt (${DA_USER})**: posted `);
  }

  console.log(`Gallery: ${Object.keys(byDate).length} days, ${gallery.length} deviations`);
}

// ── 3. Favorites ──
// Note: published_time is the original deviation's date, not when the owner favorited it.
// We skip adding these to the timeline since the dates are unreliable.
// The raw data is preserved in _raw/deviantart/api/favorites.json for future use.

const favFile = path.join(API_DIR, 'favorites.json');
if (fs.existsSync(favFile)) {
  const favs = JSON.parse(fs.readFileSync(favFile, 'utf8'));
  console.log(`Favorites: ${favs.length} items — skipping timeline (no reliable favorite date in API response)`);
}

console.log(`\nDone. Created: ${stats.created}, updated: ${stats.updated}`);
