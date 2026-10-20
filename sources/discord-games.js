// Games Discord saw running: each day's time per game, which scripts/parse-discord-games.js saves out of the data
// package's analytics heartbeats (about 3 GB) into _raw/discord/game-days.json. "Running" isn't "playing": a game
// left open counts too, and 12 hours or more in a day is marked as left open. Timeline: a line a day; a later run
// with new totals replaces it.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'discord', 'game-days.json');
const BEAT = 5 * 60e3;
// to the nearest five minutes: "3h 40m", "45m"
const fmt = (ms) => { const m = Math.round(ms / BEAT) * 5; return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`; };

module.exports = {
  id: 'discord-games',
  name: 'Discord: games running',
  describe: "Discord's data package (Activity/analytics), via node scripts/parse-discord-games.js",
  folder: 'discord',
  viewer: false,   // the viewer's own reader shows the sessions, with their times
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const ref = { file: '_raw/discord/game-sessions.json' };   // as the timeline has always cited it
    for (const [day, games] of Object.entries(JSON.parse(fs.readFileSync(file(ctx), 'utf8')))) {
      for (const [game, ms] of Object.entries(games)) yield { id: `${day}:${game}`, kind: 'running', day, text: game, data: { ms }, ref };
    }
  },

  lines(records) {
    const games = records.filter((r) => r.data.ms >= BEAT / 2).sort((a, b) => b.data.ms - a.data.ms);
    if (!games.length) return [];
    return [{ label: 'Discord: games running', text: games.map((g) => `${g.text} ${fmt(g.data.ms)}${g.data.ms >= 12 * 3600e3 ? ' (left open)' : ''}`).join(', '), ref: records[0].ref, replaces: () => true }];
  },
};
