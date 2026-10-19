#!/usr/bin/env node
// Parse Google Takeout YouTube watch + search history into daily timeline entries.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const YT_DIR = path.join(RAW, 'google/extracted/Takeout/YouTube and YouTube Music/history');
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

const MONTHS = {January:1,February:2,March:3,April:4,May:5,June:6,July:7,August:8,September:9,October:10,November:11,December:12,
  Jan:1,Feb:2,Mar:3,Apr:4,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};

// "May 21, 2026, 12:09:08 AM EDT" → "2026-05-21"
function parseGoogleDate(s) {
  const m = s.match(/(\w+)\s+(\d+),\s+(\d{4})/);
  if (!m) return null;
  const mon = MONTHS[m[1]];
  if (!mon) return null;
  return `${m[3]}-${String(mon).padStart(2,'0')}-${String(m[2]).padStart(2,'0')}`;
}

function decodeHtml(s) {
  return s.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'");
}

// -----------------------------------------------------------------------
// Watch history
// -----------------------------------------------------------------------
function processWatchHistory(byDate) {
  const file = path.join(YT_DIR, 'watch-history.html');
  if (!fs.existsSync(file)) return 0;

  const html = fs.readFileSync(file, 'utf8');
  const src = '_raw/google/extracted/Takeout/YouTube and YouTube Music/history/watch-history.html';
  let count = 0;

  // Each entry: content-cell div with text like "Watched TITLE\nCHANNEL\nDATE"
  const cellRe = /class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">([\s\S]*?)<\/div>/g;
  let m;
  while ((m = cellRe.exec(html)) !== null) {
    const inner = m[1];
    if (!inner.includes('Watched')) continue;

    // Extract title (from anchor text or plain text)
    const titleMatch = inner.match(/Watched[\s ]<a[^>]*>([\s\S]*?)<\/a>/);
    const title = titleMatch ? decodeHtml(titleMatch[1]) : null;
    if (!title) continue;

    // Extract channel
    const chanMatch = inner.match(/<\/a>[\s ]*<br>[\s ]*<a[^>]*>([^<]+)<\/a>/);
    const channel = chanMatch ? decodeHtml(chanMatch[1]) : null;

    // Extract date — last text node after the links
    const dateMatch = inner.match(/(\w+ \d+, \d{4},\s+[\d:]+\s+[AP]M\s+\w+)\s*$/m) ||
                      inner.replace(/<[^>]+>/g,' ').match(/([A-Z][a-z]+ \d+, \d{4})/);
    const dateStr = dateMatch ? parseGoogleDate(dateMatch[1]) : null;
    if (!dateStr) continue;

    if (!byDate[dateStr]) byDate[dateStr] = { watched: [], searched: [] };
    byDate[dateStr].watched.push({ title, channel });
    count++;
  }
  return count;
}

// -----------------------------------------------------------------------
// Search history
// -----------------------------------------------------------------------
function processSearchHistory(byDate) {
  const file = path.join(YT_DIR, 'search-history.html');
  if (!fs.existsSync(file)) return 0;

  const html = fs.readFileSync(file, 'utf8');
  let count = 0;

  const cellRe = /class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">([\s\S]*?)<\/div>/g;
  let m;
  while ((m = cellRe.exec(html)) !== null) {
    const inner = m[1];
    if (!inner.includes('Searched')) continue;

    const termMatch = inner.match(/Searched(?:\s+for)?\s+<a[^>]*>([^<]+)<\/a>/) ||
                      inner.match(/Searched(?:\s+for)?\s+([^\n<]+)/);
    const term = termMatch ? decodeHtml(termMatch[1]).trim() : null;
    if (!term) continue;

    const dateMatch = inner.replace(/<[^>]+>/g,' ').match(/([A-Z][a-z]+ \d+, \d{4})/);
    const dateStr = dateMatch ? parseGoogleDate(dateMatch[1]) : null;
    if (!dateStr) continue;

    if (!byDate[dateStr]) byDate[dateStr] = { watched: [], searched: [] };
    byDate[dateStr].searched.push(term);
    count++;
  }
  return count;
}

// -----------------------------------------------------------------------
// Main
// -----------------------------------------------------------------------
const byDate = {};
const watched = processWatchHistory(byDate);
const searched = processSearchHistory(byDate);

console.log(`Watched: ${watched}, Searched: ${searched}`);

const srcWatch = '_raw/google/extracted/Takeout/YouTube and YouTube Music/history/watch-history.html';
const srcSearch = '_raw/google/extracted/Takeout/YouTube and YouTube Music/history/search-history.html';

let created = 0, updated = 0, skipped = 0;

for (const [d, data] of Object.entries(byDate).sort()) {
  const lines = [];

  if (data.watched.length) {
    // Group by channel
    const byChannel = new Map();
    for (const { title, channel } of data.watched) {
      const key = channel || 'unknown';
      if (!byChannel.has(key)) byChannel.set(key, []);
      byChannel.get(key).push(title);
    }
    const parts = [...byChannel.entries()]
      .sort((a,b) => b[1].length - a[1].length)
      .map(([ch, titles]) => titles.length > 2 ? `${ch} ×${titles.length}` : titles.map(t => `"${t.slice(0,50)}"`).join(', '))
      .join('; ');
    lines.push(`- **YouTube**: watched ${data.watched.length} video(s) — ${parts} — *Source: ${srcWatch}*`);
  }

  if (data.searched.length) {
    const terms = [...new Set(data.searched)].slice(0, 5).map(t => `"${t}"`).join(', ');
    const more = data.searched.length > 5 ? ` (+${data.searched.length - 5} more)` : '';
    lines.push(`- **YouTube search**: ${terms}${more} — *Source: ${srcSearch}*`);
  }

  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Dates: ${Object.keys(byDate).length}`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
