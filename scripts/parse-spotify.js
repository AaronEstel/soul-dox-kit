#!/usr/bin/env node
// Parse Spotify extended streaming history into daily timeline entries.
// Individual plays are aggregated per day: total time + top artists.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const SPOTIFY_DIR = path.join(RAW, 'Spotify/extracted/Spotify Extended Streaming History');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_PREFIX = '_raw/Spotify/extracted/Spotify Extended Streaming History';

const MIN_MS = 30_000; // ignore plays under 30s (skips/accidental plays)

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

// Load all entries from all files
const allEntries = [];
for (const f of fs.readdirSync(SPOTIFY_DIR)) {
  if (!f.endsWith('.json')) continue;
  const data = JSON.parse(fs.readFileSync(path.join(SPOTIFY_DIR, f), 'utf8'));
  for (const entry of data) allEntries.push(entry);
}

// Group by date (UTC date from ts)
const byDate = {};
for (const entry of allEntries) {
  if (!entry.ts || entry.ms_played < MIN_MS) continue;
  const d = entry.ts.slice(0, 10);
  if (!byDate[d]) byDate[d] = { totalMs: 0, artists: {}, podcasts: {}, tracks: 0 };

  byDate[d].totalMs += entry.ms_played;
  byDate[d].tracks++;

  if (entry.master_metadata_album_artist_name) {
    const artist = entry.master_metadata_album_artist_name;
    byDate[d].artists[artist] = (byDate[d].artists[artist] || 0) + entry.ms_played;
  } else if (entry.episode_show_name) {
    const show = entry.episode_show_name;
    byDate[d].podcasts[show] = (byDate[d].podcasts[show] || 0) + entry.ms_played;
  }
}

function fmtDuration(ms) {
  const totalMin = Math.round(ms / 60000);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

let created = 0, updated = 0, skipped = 0;
for (const [d, day] of Object.entries(byDate).sort()) {
  const duration = fmtDuration(day.totalMs);

  const topArtists = Object.entries(day.artists)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name]) => name);

  const topPodcasts = Object.entries(day.podcasts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([name]) => name);

  let line = `- **Spotify**: ${duration} listened (${day.tracks} tracks)`;
  if (topArtists.length) line += ` — top: ${topArtists.join(', ')}`;
  if (topPodcasts.length) line += ` — podcasts: ${topPodcasts.join(', ')}`;
  line += ` — *Source: ${SRC_PREFIX}/*`;

  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, [line]);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else if (result === 'skipped') skipped++;
}

console.log(`Done. Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
console.log(`Total days: ${Object.keys(byDate).length}, Total entries processed: ${allEntries.filter(e => e.ms_played >= MIN_MS).length}`);
