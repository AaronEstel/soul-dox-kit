// More of Spotify's account data (spotify.com/account/privacy → Account data), unzipped into
// _raw/Spotify/extracted_2/Spotify Account Data/, beside the plays sources/spotify-account.js reads:
//   Playlist1.json (…N)   every playlist's tracks with the day each was added
//   MessageData.json      chats in the app: mostly tracks sent back and forth, with a few words
//   SearchQueries.json    searches (the last few months), typed a letter at a time
// Timeline: "Spotify playlists" (what was added to which playlist that day), "Spotify chat: Name" per chat per
// day, and "Spotify searches". A track sent in a chat is named where a playlist or the plays know it.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'Spotify', 'extracted_2', 'Spotify Account Data');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const some = (xs, max) => { const u = [...new Set(xs.filter(Boolean))]; return u.length <= max ? u.join(', ') : `${u.slice(0, max).join(', ')} and ${u.length - max} more`; };
const longest = (qs) => { const u = [...new Set(qs.map((q) => q.toLowerCase().trim()).filter(Boolean))]; return u.filter((q) => !u.some((o) => o !== q && o.startsWith(q))); };

module.exports = {
  id: 'spotify-library',
  name: 'Spotify playlists, chats and searches',
  describe: 'spotify.com/account/privacy → Account data; unzip into _raw/Spotify/extracted_2/',
  folder: 'Spotify/extracted_2',
  family: 'spotify',
  detect: (ctx) => fs.existsSync(dir(ctx)) && fs.readdirSync(dir(ctx)).some((f) => /^(Playlist\d*|MessageData|SearchQueries)\.json$/.test(f)),
  dedupe: 'label',
  dump: { message: 'thread' },

  *read(ctx) {
    const d = dir(ctx);
    const names = new Map();   // track uri -> "Song — Artist"
    for (const f of fs.readdirSync(d).filter((f) => /^Playlist\d*\.json$/.test(f)).sort()) {
      const file = path.join(d, f);
      for (const p of (readJson(file) || {}).playlists || []) {
        const seen = new Map();
        for (const it of p.items || []) {
          const t = it.track || it.localTrack || it.episode || {};
          const title = t.trackName || t.episodeName || t.uri || '', artist = t.artistName || t.showName || '';
          if (t.trackUri && title) names.set(t.trackUri, `${title}${artist ? ` — ${artist}` : ''}`);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(it.addedDate || '')) continue;
          const key = `${p.name}|${it.addedDate}|${title}|${artist}`, k = (seen.get(key) || 0) + 1;
          seen.set(key, k);
          yield { id: `add:${key}${k > 1 ? `:${k}` : ''}`, kind: 'add', day: it.addedDate, text: `${title}${artist ? ` — ${artist}` : ''}`, data: { playlist: p.name, artist, local: Boolean(it.localTrack) }, ref: { file: ctx.rel(file) } };
        }
      }
    }
    const chats = path.join(d, 'MessageData.json');
    for (const [uri, c] of Object.entries(readJson(chats) || {})) {
      const others = [...new Set((c.messages || []).map((m) => m.from).filter((f) => f && !/^\d+$/.test(f)))];
      const thread = `Spotify chat: ${others.join(', ') || 'a Spotify friend'}`;
      for (const m of c.messages || []) {
        const time = Date.parse(m.time);
        if (!time) continue;
        const sent = /^spotify:(track|album|playlist|artist|episode|show):/.exec(m.message || '');
        const text = sent ? `[sent ${/^[aeiou]/.test(sent[1]) ? 'an' : 'a'} ${sent[1]}${names.has(m.message) ? `: ${names.get(m.message)}` : ''}]` : m.message || '';
        yield { id: `chat:${m.uri || `${uri}:${m.time}`}`, kind: 'message', time, thread, author: /^\d+$/.test(m.from || '') ? ctx.config.owner.name : m.from, text, ref: { file: ctx.rel(chats) } };
      }
    }
    const searches = path.join(d, 'SearchQueries.json'), searched = new Set();
    for (const s of readJson(searches) || []) {
      const time = Date.parse((s.searchTime || '').replace(/\[.*\]$/, ''));   // "2026-02-26T03:09:15.601Z[UTC]"
      if (!time || !s.searchQuery || searched.has(`${time}:${s.searchQuery}`)) continue;   // the export repeats some rows
      searched.add(`${time}:${s.searchQuery}`);
      yield { id: `search:${s.searchTime}:${s.searchQuery}`, kind: 'search', time, text: s.searchQuery, ref: { file: ctx.rel(searches) } };
    }
  },

  lines(records) {
    const out = [];
    const adds = records.filter((r) => r.kind === 'add');
    if (adds.length) {
      const by = new Map();
      for (const r of adds) (by.get(r.data.playlist) || by.set(r.data.playlist, []).get(r.data.playlist)).push(r);
      const parts = [...by].sort((a, b) => b[1].length - a[1].length).slice(0, 6).map(([name, rs]) =>
        (rs.length <= 3 ? `${rs.map((r) => r.text).join('; ')} to "${name}"` : `${rs.length} tracks to "${name}" (${some(rs.map((r) => r.data.artist), 5)})`));
      out.push({ label: 'Spotify playlists', text: `added ${parts.join('; ')}${by.size > 6 ? `; and to ${by.size - 6} more playlists` : ''}`, ref: { file: adds[0].ref.file } });
    }
    const chats = new Map();
    for (const r of records.filter((r) => r.kind === 'message')) (chats.get(r.thread) || chats.set(r.thread, []).get(r.thread)).push(r);
    for (const [thread, rs] of chats) out.push({ label: thread, text: `${rs.length} ${rs.length === 1 ? 'message' : 'messages'}`, ref: { file: rs[0].ref.file } });
    const searches = records.filter((r) => r.kind === 'search').sort((a, b) => a.time - b.time);
    if (searches.length) { const qs = longest(searches.map((r) => r.text)); out.push({ label: 'Spotify searches', text: `${qs.slice(0, 10).map((q) => `"${q}"`).join(', ')}${qs.length > 10 ? ` and ${qs.length - 10} more` : ''}`, ref: { file: searches[0].ref.file } }); }
    return out;
  },
};
