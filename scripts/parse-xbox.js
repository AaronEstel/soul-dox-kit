#!/usr/bin/env node
// Parse the owner's Xbox profile data into daily timeline entries. The Microsoft privacy export has no
// achievements (see parse-microsoft.js), so this was pulled from xbox.com in the owner's signed-in browser,
// using the same Xbox Live calls the profile page makes:
//   _raw/xbox/xbox-profile.json
//     titles        titlehub title history: every game on the account, devices, last time played
//     achievements  achievements.xboxlive.com, per title: unlocked achievements with unlock times (UTC)
// Xbox 360 achievements earned offline carry no real time (year 0001) and are skipped.

const fs = require('fs');
const path = require('path');
const { maskPII } = require('./lib/pii');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

// _raw/ is gitignored, so from a worktree look upward for it
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const FILE = path.join(findRaw(), 'xbox', 'xbox-profile.json');
const SRC = '_raw/xbox/xbox-profile.json';
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

const NY = new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, hour: 'numeric', minute: '2-digit' });
const clock = (ms) => NY.format(new Date(ms));
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const list = (arr, max = 6) => {
  const u = [...new Set(arr)];
  const shown = u.slice(0, max);
  const more = u.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] || '');
};
const platformLabel = (devices) => (devices || []).includes('Xbox360') ? 'Xbox 360' : (devices || []).length === 1 && devices[0] === 'PC' ? 'PC' : 'Xbox';

const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const byDate = new Map();
const add = (d, line) => { if (!byDate.has(d)) byDate.set(d, []); byDate.get(d).push(line); };

// Achievements, grouped per day and game
let unlocks = 0, undated = 0;
const perDay = new Map(); // date → Map(game → {names, gs})
for (const t of Object.values(data.achievements || {})) {
  for (const a of t.unlocked || []) {
    const ms = Date.parse(a.time || '');
    if (!ms || new Date(ms).getUTCFullYear() < 2000) { undated++; continue; }
    unlocks++;
    const d = utcDate(ms);
    if (!perDay.has(d)) perDay.set(d, new Map());
    const m = perDay.get(d);
    const game = t.platform === 'Xbox360' ? `${t.name} (Xbox 360)` : t.name;
    if (!m.has(game)) m.set(game, { names: [], gs: 0, first: ms });
    const g = m.get(game);
    g.names.push(String(a.name || '').replace(/\s+/g, ' ').trim()); g.gs += Number(a.gs) || 0; g.first = Math.min(g.first, ms);
  }
}
for (const [d, m] of perDay) {
  const parts = [...m].sort((a, b) => a[1].first - b[1].first).map(([game, g]) => `${game} — ${list(g.names)}${g.gs ? ` (${g.gs} G)` : ''}, from ${clock(g.first)}`);
  add(d, `- **Xbox achievements**: ${parts.join('; ')} — *Source: ${SRC}*`);
}

// Last time each title was played
for (const t of data.titles || []) {
  const ms = Date.parse((t.titleHistory && t.titleHistory.lastTimePlayed) || '');
  if (!ms) continue;
  const a = t.achievement || {};
  const score = a.currentGamerscore ? ` — ${a.currentGamerscore} G${a.totalGamerscore ? ' of ' + a.totalGamerscore : ''}` : '';
  // minutesPlayed (from OpenXBL) counts time the game was running, so it can include idle and Quick Resume time
  const m = t.minutesPlayed;
  const time = m ? ` — ${m >= 60 ? Math.round(m / 60) + ' h' : m + ' min'} on record` : '';
  add(utcDate(ms), `- **Xbox (last played)**: ${t.name} (${platformLabel(t.devices)})${score}${time} — *Source: ${SRC}*`);
}

if (process.argv.includes('--dry')) {
  const want = process.argv.find(a => /^\d{4}/.test(a));
  for (const [d, lines] of [...byDate].sort()) if (!want || d.startsWith(want)) for (const l of lines) console.log(d, l.replace(/ — \*Source:.*$/, ''));
  console.log(`(dry run) ${[...byDate.values()].flat().length} lines on ${byDate.size} days; ${unlocks} dated unlocks, ${undated} undated skipped`);
  process.exit(0);
}

function appendLines(filePath, dateStr, newLines) {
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
let created = 0, updated = 0, skipped = 0;
for (const [d, lines] of [...byDate].sort()) {
  const r = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
  if (r === 'created') created++; else if (r === 'updated') updated++; else skipped++;
}
console.log(`${unlocks} dated unlocks (${undated} undated skipped); ${[...byDate.values()].flat().length} lines on ${byDate.size} days`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
