#!/usr/bin/env node
// Parse Spotify account data dump (extracted_2/Spotify Account Data/).
//
// 1. StreamingHistory_music_*.json  → new dates only (after first-dump cutoff)
// 2. StreamingHistory_podcast_0.json → podcast listening entries
// 3. Wrapped2025.json → memory/spotify-wrapped-2025.md snapshot

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const config = require('./lib/config');
const { DATA, RAW } = require('./lib/paths');

const ACCT_DIR = path.join(RAW, 'Spotify/extracted_2/Spotify Account Data');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const MEMORY_DIR = path.join(DATA, 'memory');

// Days the extended streaming history already covers are skipped: the first day after it (config.spotify.musicCutoff).
const MUSIC_CUTOFF = config.spotify.musicCutoff;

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

function msToHM(ms) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// "2025-05-23 14:39" → "2025-05-23"
function endTimeToDate(s) {
  return s.slice(0, 10);
}

// -----------------------------------------------------------------------
// 1. Music streaming history — new dates only
// -----------------------------------------------------------------------
function processMusicHistory() {
  const src = '_raw/Spotify/extracted_2/Spotify Account Data/StreamingHistory_music_*.json';
  const files = ['StreamingHistory_music_0.json', 'StreamingHistory_music_1.json']
    .map(f => path.join(ACCT_DIR, f))
    .filter(f => fs.existsSync(f));

  const byDate = {};
  for (const file of files) {
    const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const e of entries) {
      if (!e.endTime || !e.artistName) continue;
      if (e.msPlayed < 30000) continue;
      const d = endTimeToDate(e.endTime);
      if (MUSIC_CUTOFF && d < MUSIC_CUTOFF) continue;
      if (!byDate[d]) byDate[d] = { ms: 0, tracks: 0, artists: {} };
      byDate[d].ms += e.msPlayed;
      byDate[d].tracks++;
      byDate[d].artists[e.artistName] = (byDate[d].artists[e.artistName] || 0) + e.msPlayed;
    }
  }

  let created = 0, updated = 0, skipped = 0;
  const srcNote = '_raw/Spotify/extracted_2/Spotify Account Data/';

  for (const [d, data] of Object.entries(byDate).sort()) {
    const top = Object.entries(data.artists)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name]) => name)
      .join(', ');
    const line = `- **Spotify**: ${msToHM(data.ms)} listened (${data.tracks} tracks) — top: ${top} — *Source: ${srcNote}*`;
    const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, [line]);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
  }

  console.log(`Music (new dates only): ${Object.keys(byDate).length} days — Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

// -----------------------------------------------------------------------
// 2. Podcast history
// -----------------------------------------------------------------------
function processPodcasts() {
  const file = path.join(ACCT_DIR, 'StreamingHistory_podcast_0.json');
  if (!fs.existsSync(file)) return;

  const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  const byDate = {};
  const src = '_raw/Spotify/extracted_2/Spotify Account Data/StreamingHistory_podcast_0.json';

  for (const e of entries) {
    if (!e.endTime || !e.podcastName) continue;
    if (e.msPlayed < 30000) continue;
    const d = endTimeToDate(e.endTime);
    if (!byDate[d]) byDate[d] = [];
    byDate[d].push(`- **Spotify podcast**: "${e.episodeName}" (${e.podcastName}) — ${msToHM(e.msPlayed)} — *Source: ${src}*`);
  }

  let created = 0, updated = 0, skipped = 0;
  for (const [d, lines] of Object.entries(byDate).sort()) {
    const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
  }

  const total = Object.values(byDate).flat().length;
  console.log(`Podcasts: ${total} entries across ${Object.keys(byDate).length} days — Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

// -----------------------------------------------------------------------
// 3. Wrapped2025 memory snapshot
// -----------------------------------------------------------------------
function processWrapped() {
  const file = path.join(ACCT_DIR, 'Wrapped2025.json');
  if (!fs.existsSync(file)) return;

  const w = JSON.parse(fs.readFileSync(file, 'utf8'));
  const totalHours = Math.round(w.yearlyMetrics.totalMsListened / 3600000);
  const uniqueArtists = w.topArtists?.numUniqueArtists ?? '?';
  const uniqueTracks = w.topTracks?.numUniqueTracks ?? '?';
  const topFanPct = w.topArtists?.topNPercentileFan
    ? `top ${(w.topArtists.topNPercentileFan * 100).toFixed(1)}%`
    : null;

  const outPath = path.join(MEMORY_DIR, 'spotify-wrapped-2025.md');
  const content = `# Spotify Wrapped 2025

Snapshot from Spotify's 2025 year-end data export.

## Listening Stats
- **Total listening time**: ~${totalHours} hours
- **Unique artists heard**: ${uniqueArtists}
- **Unique tracks heard**: ${uniqueTracks}
${topFanPct ? `- **Top artist superfan rank**: ${topFanPct} fan of top artist` : ''}

## Notes
- Top artists/tracks/genres are stored by Spotify URI in the raw export and cannot be resolved without the Spotify API.
- Actual top artists by listening time are visible in the full streaming history (parse-spotify.js output in timeline/daily/).
- Source: \`_raw/Spotify/extracted_2/Spotify Account Data/Wrapped2025.json\`
`;

  if (!fs.existsSync(outPath)) {
    fs.writeFileSync(outPath, content, 'utf8');
    console.log('Wrapped2025: wrote memory/spotify-wrapped-2025.md');
  } else {
    console.log('Wrapped2025: memory/spotify-wrapped-2025.md already exists, skipping');
  }
}

async function main() {
  processMusicHistory();
  processPodcasts();
  processWrapped();
}

main().catch(console.error);
