// Spotify's account data (spotify.com/account/privacy → Account data, the quicker download), unzipped into
// _raw/Spotify/extracted_2/Spotify Account Data/: StreamingHistory_music_*.json (only days after
// config.spotify.musicCutoff, which the extended history in spotify.js doesn't cover), StreamingHistory_podcast_0.json
// and Wrapped2025.json (saved once as memory/spotify-wrapped-2025.md). Plays under 30 seconds are left out.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'Spotify', 'extracted_2', 'Spotify Account Data');
const hm = (ms) => { const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000); return h ? `${h}h ${m}m` : `${m}m`; };

module.exports = {
  id: 'spotify-account',
  name: 'Spotify account data',
  describe: 'spotify.com/account/privacy → Account data; unzip into _raw/Spotify/extracted_2/',
  folder: 'Spotify/extracted_2',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const cutoff = (ctx.config.spotify || {}).musicCutoff;
    for (const f of ['StreamingHistory_music_0.json', 'StreamingHistory_music_1.json']) {
      const file = path.join(dir(ctx), f);
      if (!fs.existsSync(file)) continue;
      for (const [i, e] of JSON.parse(fs.readFileSync(file, 'utf8')).entries()) {
        if (!e.endTime || !e.artistName || e.msPlayed < 30000) continue;
        const day = e.endTime.slice(0, 10);
        if (cutoff && day < cutoff) continue;
        yield { id: `${f}:${i}`, kind: 'play', day, text: `${e.artistName} — ${e.trackName}`, data: { ms: e.msPlayed, artist: e.artistName }, ref: { file: `${ctx.rel(dir(ctx))}/` } };
      }
    }
    const pod = path.join(dir(ctx), 'StreamingHistory_podcast_0.json');
    if (fs.existsSync(pod)) {
      for (const [i, e] of JSON.parse(fs.readFileSync(pod, 'utf8')).entries()) {
        if (e.endTime && e.podcastName && e.msPlayed >= 30000) yield { id: `podcast:${i}`, kind: 'podcast', day: e.endTime.slice(0, 10), text: `"${e.episodeName}" (${e.podcastName}) — ${hm(e.msPlayed)}`, ref: { file: ctx.rel(pod) } };
      }
    }
  },

  lines(records) {
    const out = [];
    const plays = records.filter((r) => r.kind === 'play');
    if (plays.length) {
      const artists = {};
      for (const p of plays) artists[p.data.artist] = (artists[p.data.artist] || 0) + p.data.ms;
      const top = Object.entries(artists).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n).join(', ');
      out.push({ label: 'Spotify', text: `${hm(plays.reduce((s, p) => s + p.data.ms, 0))} listened (${plays.length} tracks) — top: ${top}`, ref: plays[0].ref });
    }
    for (const r of records.filter((r) => r.kind === 'podcast')) out.push({ label: 'Spotify podcast', text: r.text, ref: r.ref });
    return out;
  },

  // the year's Wrapped as a memory document, written once
  finish(records, ctx) {
    const file = path.join(dir(ctx), 'Wrapped2025.json'), out = path.join(ctx.DATA, 'memory', 'spotify-wrapped-2025.md');
    if (!fs.existsSync(file) || fs.existsSync(out)) return null;
    const w = JSON.parse(fs.readFileSync(file, 'utf8'));
    const fan = w.topArtists?.topNPercentileFan ? `top ${(w.topArtists.topNPercentileFan * 100).toFixed(1)}%` : null;
    fs.writeFileSync(out, `# Spotify Wrapped 2025
Snapshot from Spotify's 2025 year-end data export.
## Listening Stats
- **Total listening time**: ~${Math.round(w.yearlyMetrics.totalMsListened / 3600000)} hours
- **Unique artists heard**: ${w.topArtists?.numUniqueArtists ?? '?'}
- **Unique tracks heard**: ${w.topTracks?.numUniqueTracks ?? '?'}
${fan ? `- **Top artist superfan rank**: ${fan} fan of top artist` : ''}
## Notes
- Top artists/tracks/genres are stored by Spotify URI in the raw export and cannot be resolved without the Spotify API.
- Actual top artists by listening time are visible in the full streaming history (the Spotify lines of the daily timeline, from sources/spotify.js).
- Source: \`_raw/Spotify/extracted_2/Spotify Account Data/Wrapped2025.json\`
`);
    return 'wrote memory/spotify-wrapped-2025.md';
  },
};
