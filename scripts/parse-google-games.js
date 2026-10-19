#!/usr/bin/env node
// Parse Google Play Games Services exports into daily timeline entries.
// Sources: Global/Playtime.html, Games/*/Achievements.html

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const GAMES_DIR = path.join(RAW, 'google/extracted/Takeout/Google Play Games Services');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_BASE = '_raw/google/extracted/Takeout/Google Play Games Services';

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

// Last segment of package name, titlecased
function pkgToName(pkg) {
  const seg = pkg.split('.').pop().replace(/_/g, ' ');
  return seg.charAt(0).toUpperCase() + seg.slice(1);
}

// "Sep 28, 2025" or "September 28, 2025 at 6:14:27 AM UTC" → "YYYY-MM-DD"
const MONTHS = {January:1,February:2,March:3,April:4,May:5,June:6,July:7,August:8,September:9,October:10,November:11,December:12,
  Jan:1,Feb:2,Mar:3,Apr:4,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};
function parseDate(s) {
  if (!s) return null;
  // Try ISO first
  const iso = new Date(s);
  if (!isNaN(iso)) return iso.toISOString().slice(0, 10);
  const m = s.match(/([A-Z][a-z]+)\s+(\d+),\s+(\d{4})/);
  if (!m) return null;
  const mon = MONTHS[m[1]];
  if (!mon) return null;
  return `${m[3]}-${String(mon).padStart(2,'0')}-${String(m[2]).padStart(2,'0')}`;
}

const byDate = {};
function add(date, line) {
  if (!date) return;
  if (!byDate[date]) byDate[date] = [];
  byDate[date].push(line);
}

// -----------------------------------------------------------------------
// Playtime (Global/Playtime.html)
// -----------------------------------------------------------------------
let playtimeDays = 0;
const playtimeFile = path.join(GAMES_DIR, 'Global/Playtime.html');
if (fs.existsSync(playtimeFile)) {
  const html = fs.readFileSync(playtimeFile, 'utf8');
  // Each outer row: <tr><td>DATE</td><td><inner table></td></tr>
  const outerRe = /<tr><td[^>]*>([^<]+)<\/td><td>([\s\S]*?)<\/td><\/tr>/g;
  let m;
  while ((m = outerRe.exec(html)) !== null) {
    const date = parseDate(m[1].trim());
    if (!date) continue;
    // Extract inner rows: package, duration, ...
    const innerCells = [...m[2].matchAll(/<td[^>]*>([^<]+)<\/td>/g)].map(r => r[1].trim());
    // Cells come in groups of 4-5: [package, duration, firstStart, lastEnd, (sessions)]
    const games = [];
    for (let i = 0; i < innerCells.length; i += 5) {
      const pkg = innerCells[i];
      const dur = innerCells[i + 1];
      if (!pkg || !dur) continue;
      games.push(`${pkgToName(pkg)} (${dur})`);
    }
    if (!games.length) continue;
    add(date, `- **Google Play Games (playtime)**: ${games.join('; ')} — *Source: ${SRC_BASE}/Global/Playtime.html*`);
    playtimeDays++;
  }
}

// -----------------------------------------------------------------------
// Achievements (Games/*/Achievements.html)
// -----------------------------------------------------------------------
let achievementCount = 0;
const gamesSubdir = path.join(GAMES_DIR, 'Games');
if (fs.existsSync(gamesSubdir)) {
  for (const gameName of fs.readdirSync(gamesSubdir)) {
    const achFile = path.join(gamesSubdir, gameName, 'Achievements.html');
    if (!fs.existsSync(achFile)) continue;
    const html = fs.readFileSync(achFile, 'utf8');

    // Each row: Name, State, Steps, Date Last Updated, Date Revealed, Date Steps Last Incremented, XP
    const rows = [...html.matchAll(/<TR>([\s\S]*?)<\/TR>/gi)].slice(1); // skip header
    for (const row of rows) {
      const cells = [...row[1].matchAll(/<TD[^>]*>([\s\S]*?)<\/TD>/gi)].map(c => c[1].trim());
      if (cells.length < 4) continue;
      const [name, state, , dateUpdated, dateRevealed] = cells;
      if (state !== 'Unlocked') continue;
      const date = parseDate(dateUpdated || dateRevealed);
      if (!date) continue;
      add(date, `- **Google Play Games (achievement)**: "${name}" in ${gameName} — *Source: ${SRC_BASE}/Games/${gameName}/Achievements.html*`);
      achievementCount++;
    }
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

console.log(`Playtime days: ${playtimeDays}, Achievements unlocked: ${achievementCount}`);
console.log(`Dates: ${Object.keys(byDate).length}`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
