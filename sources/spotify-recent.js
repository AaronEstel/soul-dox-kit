// Spotify listening since the last export, from the Web API's "recently played" as scripts/fetch-spotify-recent.js
// saves it to _raw/Spotify/api/recent.jsonl. It fills in only the days after the newest day either export covers
// (the extended streaming history in spotify.js, the account data in spotify-account.js): when a new export
// arrives, it takes those days over. Timeline: one line a day, like the exports'. The API says when a track
// was played and how long the track is, not how long it was listened to, so a play counts for the track's length
// or the time since the play before it, whichever is shorter; plays under 30 seconds are left out. No podcasts.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'Spotify', 'api', 'recent.jsonl');
const MIN_MS = 30000;
const dur = (ms) => { const t = Math.round(ms / 60000); if (t < 60) return `${t}m`; const h = Math.floor(t / 60), m = t % 60; return m ? `${h}h ${m}m` : `${h}h`; };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return []; } };

// the newest day (UTC) an export has plays for
function exportsThrough(ctx) {
  let last = '';
  const ext = path.join(ctx.RAW, 'Spotify', 'extracted', 'Spotify Extended Streaming History');
  if (fs.existsSync(ext)) for (const f of fs.readdirSync(ext).filter((f) => f.endsWith('.json'))) for (const e of readJson(path.join(ext, f))) if (e.ts && e.ts.slice(0, 10) > last) last = e.ts.slice(0, 10);
  const acct = path.join(ctx.RAW, 'Spotify', 'extracted_2', 'Spotify Account Data');
  for (const f of ['StreamingHistory_music_0.json', 'StreamingHistory_music_1.json']) for (const e of readJson(path.join(acct, f))) if (e.endTime && e.endTime.slice(0, 10) > last) last = e.endTime.slice(0, 10);
  return last;
}

module.exports = {
  id: 'spotify-recent',
  name: 'Spotify (recently played)',
  describe: 'saved hourly from Spotify\'s Web API by scripts/fetch-spotify-recent.js into _raw/Spotify/api/ (see that script to set it up)',
  folder: 'Spotify/api',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    const through = exportsThrough(ctx);
    const plays = fs.readFileSync(file(ctx), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => (a.played_at < b.played_at ? -1 : 1));
    let prev = 0;
    const seen = new Set();
    for (const p of plays) {
      const t = Date.parse(p.played_at);
      if (seen.has(p.played_at)) continue;
      seen.add(p.played_at);
      const ms = Math.min(p.duration_ms || 0, prev ? t - prev : Infinity);
      prev = t;
      if (p.played_at.slice(0, 10) <= through) continue;
      yield { id: p.played_at, kind: 'play', time: t, text: `${p.artist} — ${p.track}`, data: { ms, artist: (p.artist || '').split(', ')[0] || null }, ref: { file: ctx.rel(file(ctx)) } };
    }
  },

  lines(records, ctx) {
    const plays = records.filter((r) => r.data.ms >= MIN_MS);
    if (!plays.length) return [];
    const artists = {};
    let ms = 0;
    for (const r of plays) { ms += r.data.ms; if (r.data.artist) artists[r.data.artist] = (artists[r.data.artist] || 0) + r.data.ms; }
    const top = Object.entries(artists).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
    return [{ label: 'Spotify', text: `about ${dur(ms)} listened (${plays.length} tracks)${top.length ? ` — top: ${top.join(', ')}` : ''}`, ref: { file: `${ctx.rel(path.dirname(file(ctx)))}/` } }];
  },
};
