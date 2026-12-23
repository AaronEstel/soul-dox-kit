// Xbox profile data, pulled from xbox.com in the owner's signed-in browser with the same Xbox Live calls the profile
// page makes (the Microsoft privacy export has no achievements): _raw/xbox/xbox-profile.json, with titles (every
// game on the account and when it was last played) and achievements (unlock times, UTC). Xbox 360 achievements
// earned offline carry no real time (year 0001) and are left out. Timeline: a line a day for achievements, and one
// per game on the day it was last played. scripts/fetch-openxbl.js --refresh keeps the file current through OpenXBL
// and saves how many minutes each game was played between one run and the next (_raw/xbox/playtime.jsonl): a line a
// day for that, on the day the game was last played. Xbox counts the time a game was running, idle included.

const fs = require('fs');
const path = require('path');
const { clock12 } = require('../scripts/lib/local-time');

const file = (ctx) => path.join(ctx.RAW, 'xbox', 'xbox-profile.json');
const list = (arr, max = 6) => {
  const u = [...new Set(arr)], shown = u.slice(0, max), more = u.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] || '';
};
const platform = (devices) => ((devices || []).includes('Xbox360') ? 'Xbox 360' : (devices || []).length === 1 && devices[0] === 'PC' ? 'PC' : 'Xbox');

module.exports = {
  id: 'xbox',
  name: 'Xbox',
  describe: 'saved from xbox.com in your signed-in browser into _raw/xbox/xbox-profile.json',
  folder: 'xbox',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const data = JSON.parse(fs.readFileSync(file(ctx), 'utf8'));
    const ref = { file: ctx.rel(file(ctx)) };
    for (const [id, t] of Object.entries(data.achievements || {})) {
      for (const [i, a] of (t.unlocked || []).entries()) {
        const ms = Date.parse(a.time || '');
        if (!ms || new Date(ms).getUTCFullYear() < 2000) continue;
        yield { id: `ach:${id}:${i}`, kind: 'achievement', time: ms, text: String(a.name || '').replace(/\s+/g, ' ').trim(),
          data: { game: t.platform === 'Xbox360' ? `${t.name} (Xbox 360)` : t.name, gs: Number(a.gs) || 0 }, ref };
      }
    }
    for (const [i, t] of (data.titles || []).entries()) {
      const ms = Date.parse(t.titleHistory?.lastTimePlayed || '');
      if (!ms) continue;
      const a = t.achievement || {};
      yield { id: `played:${i}`, kind: 'lastplayed', time: ms, text: t.name,
        data: { platform: platform(t.devices), score: a.currentGamerscore ? ` — ${a.currentGamerscore} G${a.totalGamerscore ? ` of ${a.totalGamerscore}` : ''}` : '', minutes: t.minutesPlayed }, ref };
    }
    const log = path.join(ctx.RAW, 'xbox', 'playtime.jsonl');
    if (fs.existsSync(log)) for (const [i, p] of fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).entries()) {
      const from = Date.parse(p.since), to = Date.parse(p.at), last = Date.parse(p.last_played || '');
      const days = Math.round((to - from) / 864e5);
      yield { id: `time:${i}`, kind: 'played', time: last > from && last <= to ? last : to - 12 * 3600e3, text: p.name,
        data: { minutes: p.minutes, total: p.total, span: days > 1 ? [p.since.slice(0, 10), p.at.slice(0, 10)] : null }, ref: { file: ctx.rel(log) } };
    }
  },

  lines(records, ctx) {
    const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`);
    // on the owner's clock where they lived then, not the zone they live in now
    const clock = { format: (d) => clock12(d.getTime()) };
    const out = [];
    const games = new Map();
    for (const r of records.filter((r) => r.kind === 'achievement')) {
      const g = games.get(r.data.game) || games.set(r.data.game, { names: [], gs: 0, first: r.time }).get(r.data.game);
      g.names.push(r.text); g.gs += r.data.gs; g.first = Math.min(g.first, r.time);
    }
    if (games.size) {
      const parts = [...games].sort((a, b) => a[1].first - b[1].first).map(([game, g]) => `${game} — ${list(g.names)}${g.gs ? ` (${g.gs} G)` : ''}, from ${clock.format(new Date(g.first))}`);
      out.push({ label: 'Xbox achievements', text: parts.join('; '), ref: records[0].ref });
    }
    const played = records.filter((r) => r.kind === 'played').sort((a, b) => b.data.minutes - a.data.minutes);
    // totals taken some days apart can't say which of the days the play was on
    if (played.length) out.push({ label: 'Xbox play', text: played.map((r) => `${r.text} — ${hm(r.data.minutes)} running${r.data.span ? ` between ${r.data.span[0]} and ${r.data.span[1]}, last played this day` : ''} (${hm(r.data.total - r.data.total % (r.data.total >= 60 ? 60 : 1))} in all)`).join('; '), ref: played[0].ref });
    for (const r of records.filter((r) => r.kind === 'lastplayed')) {
      // minutesPlayed counts time the game was running, idle and Quick Resume included
      const m = r.data.minutes;
      out.push({ label: 'Xbox (last played)', text: `${r.text} (${r.data.platform})${r.data.score}${m ? ` — ${m >= 60 ? `${Math.round(m / 60)} h` : `${m} min`} on record` : ''}`, ref: r.ref });
    }
    return out;
  },
};
