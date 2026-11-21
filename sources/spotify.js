// Spotify's extended streaming history (spotify.com/account/privacy → Extended streaming history), unzipped into
// _raw/Spotify/extracted/Spotify Extended Streaming History/. One record per play; the timeline gets one line a
// day: time listened, tracks, top artists and podcasts, leaving out plays under 30 seconds (skips).

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'Spotify', 'extracted', 'Spotify Extended Streaming History');
const MIN_MS = 30000;
const dur = (ms) => { const t = Math.round(ms / 60000); if (t < 60) return `${t}m`; const h = Math.floor(t / 60), m = t % 60; return m ? `${h}h ${m}m` : `${h}h`; };
const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);

module.exports = {
  id: 'spotify',
  name: 'Spotify listening',
  describe: 'spotify.com/account/privacy → Extended streaming history; unzip into _raw/Spotify/extracted/',
  folder: 'Spotify/extracted',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.endsWith('.json'))) {
      for (const [i, e] of JSON.parse(fs.readFileSync(path.join(dir(ctx), f), 'utf8')).entries()) {
        if (!e.ts) continue;
        yield {
          id: `${f}:${i}`, kind: 'play', time: Date.parse(e.ts),
          text: e.master_metadata_track_name ? `${e.master_metadata_album_artist_name} — ${e.master_metadata_track_name}` : e.episode_name ? `${e.episode_show_name} — ${e.episode_name}` : '',
          data: { ms: e.ms_played || 0, artist: e.master_metadata_album_artist_name || null, show: e.episode_show_name || null },
          ref: { file: ctx.rel(path.join(dir(ctx), f)), locator: `play ${i + 1}` },
        };
      }
    }
  },

  lines(records, ctx) {
    const plays = records.filter((r) => r.data.ms >= MIN_MS);
    if (!plays.length) return [];
    const artists = {}, shows = {};
    let ms = 0;
    for (const r of plays) {
      ms += r.data.ms;
      if (r.data.artist) artists[r.data.artist] = (artists[r.data.artist] || 0) + r.data.ms;
      else if (r.data.show) shows[r.data.show] = (shows[r.data.show] || 0) + r.data.ms;
    }
    const a = top(artists, 3), p = top(shows, 2);
    // the line cites the folder, which the viewer opens as one day's listening
    return [{ label: 'Spotify', text: `${dur(ms)} listened (${plays.length} tracks)${a.length ? ` — top: ${a.join(', ')}` : ''}${p.length ? ` — podcasts: ${p.join(', ')}` : ''}`, ref: { file: `${ctx.rel(dir(ctx))}/` } }];
  },
};
