#!/usr/bin/env node
// Steam Web API: what the browser scrape can't get or would have to be redone for. The friends list with "friends
// since" dates, friends' current display names, the account's creation date, and (see playtime below) what was
// played since the last run. Made to run daily: three requests, and one more per game played.
// Needs STEAM_API_KEY in .env and the SteamID64 in _raw/steam/steam-id.txt.
// Writes _raw/steam/steam-api.json; sources/steam.js turns it into daily lines.

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

function findUp(name) {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
    dir = path.dirname(dir);
  }
  throw new Error(`${name} not found`);
}
for (const line of fs.readFileSync(findUp('.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const KEY = process.env.STEAM_API_KEY;
if (!KEY) { console.error('STEAM_API_KEY missing from .env'); process.exit(1); }
const STEAM = path.join(findUp('_raw'), 'steam');
const ME = fs.readFileSync(path.join(STEAM, 'steam-id.txt'), 'utf8').trim();

const api = async (p) => {
  const r = await fetch(`https://api.steampowered.com${p}${p.includes('?') ? '&' : '?'}key=${encodeURIComponent(KEY)}`);
  if (!r.ok) throw new Error(`${p.split('?')[0]} → HTTP ${r.status}`);
  return r.json();
};

// What was played since the last run. Steam only gives each game's total minutes and when it was last played, so
// this keeps the totals (_raw/steam/playtime-state.json) and saves what each grew by to _raw/steam/playtime.jsonl:
// run daily, that is a day's play per game. The first run counts from the totals the browser saved in
// steam-community.json, if it's there. For the games played, achievements unlocked since then are saved with their
// times to _raw/steam/achievements-api.jsonl (a game whose stats Steam won't give is skipped).
//
// The Web API only gives achievements when the profile's game details are public. The Steam client on this
// computer keeps them too, for the games run here: appcache/stats/UserGameStats_<account>_<app>.bin holds the
// unlock times and UserGameStatsSchema_<app>.bin the names. localAchievements() reads those, so a private profile
// loses nothing. Steam's folder: config.steam.dir, else the usual places.
function binaryVdf(b) {
  let i = 0;
  const str = () => { const e = b.indexOf(0, i); const s = b.toString('utf8', i, e); i = e + 1; return s; };
  const obj = () => {
    const o = {};
    for (;;) {
      const t = b[i++];
      if (t === 8 || t === undefined) return o;
      const k = str();
      if (t === 0) o[k] = obj(); else if (t === 1) o[k] = str(); else if (t === 2) { o[k] = b.readInt32LE(i); i += 4; } else if (t === 3) { o[k] = b.readFloatLE(i); i += 4; }
      else if (t === 7) { o[k] = b.readBigUInt64LE(i).toString(); i += 8; } else throw new Error(`unknown field type ${t}`);
    }
  };
  return obj();
}
// -> [{ appid, game, apiname, name, unlocktime }] unlocked after `since` (seconds) in the files changed after `changedSince` (ms)
function localAchievements(since, changedSince, names) {
  const os = require('os');
  const dirs = [(require('./lib/config').steam || {}).dir, 'C:/Program Files (x86)/Steam', 'C:/Program Files/Steam', path.join(os.homedir(), '.steam/steam'), path.join(os.homedir(), 'Library/Application Support/Steam')].filter(Boolean);
  const stats = dirs.map((d) => path.join(d, 'appcache', 'stats')).find((d) => fs.existsSync(d));
  if (!stats) return null;
  const account = (BigInt(ME) - 76561197960265728n).toString(), out = [];
  for (const f of fs.readdirSync(stats)) {
    const m = f.match(/^UserGameStats_(\d+)_(\d+)\.bin$/);
    if (!m || m[1] !== account || fs.statSync(path.join(stats, f)).mtimeMs <= changedSince) continue;
    try {
      const cache = Object.values(binaryVdf(fs.readFileSync(path.join(stats, f))))[0] || {};
      const schema = (binaryVdf(fs.readFileSync(path.join(stats, `UserGameStatsSchema_${m[2]}.bin`)))[m[2]]) || {};
      for (const [sid, v] of Object.entries(cache)) {
        for (const [bit, t] of Object.entries((v && v.AchievementTimes) || {})) {
          if (!(t > since)) continue;
          const d = (((schema.stats || {})[sid] || {}).bits || {})[bit] || {};
          const shown = d.display && d.display.name;
          out.push({ appid: Number(m[2]), game: names.get(Number(m[2])) || schema.gamename || `app ${m[2]}`, apiname: d.name || `${sid}_${bit}`, name: (shown && (shown.english || Object.values(shown).find((x) => typeof x === 'string'))) || d.name || `${sid}_${bit}`, unlocktime: t });
        }
      }
    } catch { /* a file Steam is writing, or a schema that isn't there */ }
  }
  return out;
}

async function playtime() {
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(STEAM, f), 'utf8')); } catch { return d; } };
  const games = ((await api(`/IPlayerService/GetOwnedGames/v1/?steamid=${ME}&include_appinfo=1&include_played_free_games=1`)).response || {}).games;
  if (!games) { console.log('Playtime: Steam gave no games list (is the profile\'s game details private?)'); return; }
  // games played lately that aren't owned (borrowed through family sharing)
  for (const g of ((await api(`/IPlayerService/GetRecentlyPlayedGames/v1/?steamid=${ME}`)).response || {}).games || []) if (!games.some((x) => x.appid === g.appid)) games.push(g);

  let state = readJson('playtime-state.json', null);
  if (!state) {
    const c = readJson('steam-community.json', null);
    state = c && c.exportedAt ? { at: c.exportedAt, games: Object.fromEntries((c.ownedGames || []).map((g) => [g.appid, g.playtime_forever || 0])) } : null;
  }
  const now = new Date().toISOString();
  const next = { at: now, games: Object.fromEntries(games.map((g) => [g.appid, g.playtime_forever || 0])) };
  if (!state) {   // nothing to count from: this run is the starting point
    fs.writeFileSync(path.join(STEAM, 'playtime-state.json'), JSON.stringify(next));
    console.log(`Playtime: totals of ${games.length} games saved as the starting point`);
    return;
  }
  // a game the last totals didn't have counts from zero only if it wasn't owned then (a new game), which they can't
  // tell from one that was hidden; a new game's whole playtime is since then either way
  const played = games.map((g) => ({ g, minutes: (g.playtime_forever || 0) - (state.games[g.appid] || 0) })).filter((x) => x.minutes > 0);
  const rows = played.map(({ g, minutes }) => ({ at: now, since: state.at, appid: g.appid, name: g.name, minutes, total: g.playtime_forever, last_played: g.rtime_last_played || null }));

  const since = Date.parse(state.at) / 1000, unlocked = [];
  // this computer's Steam first: everything unlocked since the browser's copy of the profile (or ever, without one)
  // in the files changed since the last look, less what's already saved
  const saved = new Set((() => { try { return fs.readFileSync(path.join(STEAM, 'achievements-api.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })().map((u) => `${u.appid}|${u.apiname}`));
  const community = readJson('steam-community.json', null);
  const local = localAchievements(community && community.exportedAt ? Date.parse(community.exportedAt) / 1000 : 0, Date.parse(state.localAt || 0), new Map(games.map((g) => [g.appid, g.name])));
  for (const u of local || []) if (!saved.has(`${u.appid}|${u.apiname}`)) { saved.add(`${u.appid}|${u.apiname}`); unlocked.push(u); }
  next.localAt = local ? now : state.localAt;
  for (const { g } of played) {
    if (g.has_community_visible_stats === false) continue;
    let a;
    try { a = await api(`/ISteamUserStats/GetPlayerAchievements/v1/?steamid=${ME}&appid=${g.appid}&l=english`); } catch { continue; }   // no achievements, or none Steam will show
    for (const x of (a.playerstats || {}).achievements || []) if (x.achieved && x.unlocktime > since && !saved.has(`${g.appid}|${x.apiname}`)) { saved.add(`${g.appid}|${x.apiname}`); unlocked.push({ appid: g.appid, game: g.name, apiname: x.apiname, name: x.name || x.apiname, unlocktime: x.unlocktime }); }
  }
  const add = (f, xs) => { if (xs.length) fs.appendFileSync(path.join(STEAM, f), xs.map((x) => `${JSON.stringify(x)}\n`).join('')); };
  add('playtime.jsonl', rows);
  add('achievements-api.jsonl', unlocked);
  fs.writeFileSync(path.join(STEAM, 'playtime-state.json'), JSON.stringify(next));   // last: a run that stops early counts again
  const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);
  console.log(`Playtime since ${state.at.slice(0, 10)}: ${rows.length ? rows.sort((a, b) => b.minutes - a.minutes).slice(0, 5).map((r) => `${r.name} ${hm(r.minutes)}`).join(', ') : 'none'}${rows.length > 5 ? ` and ${rows.length - 5} more` : ''}; ${unlocked.length} achievements`);
}

(async () => {
  const friends = ((await api(`/ISteamUser/GetFriendList/v1/?steamid=${ME}&relationship=friend`)).friendslist || {}).friends || [];
  const ids = [ME, ...friends.map(f => f.steamid)];
  const players = [];
  for (let i = 0; i < ids.length; i += 100) {
    const j = await api(`/ISteamUser/GetPlayerSummaries/v2/?steamids=${ids.slice(i, i + 100).join(',')}`);
    players.push(...((j.response || {}).players || []));
  }
  const byId = new Map(players.map(p => [p.steamid, p]));
  const me = byId.get(ME) || {};
  const out = {
    fetchedAt: new Date().toISOString(),
    account: { timecreated: me.timecreated || null },
    friends: friends.map(f => ({ steamid: f.steamid, friend_since: f.friend_since, name: (byId.get(f.steamid) || {}).personaname || null })),
  };
  fs.writeFileSync(path.join(STEAM, 'steam-api.json'), JSON.stringify(out, null, 1));
  const dated = out.friends.filter(f => f.friend_since).sort((a, b) => a.friend_since - b.friend_since);
  console.log(`Friends: ${out.friends.length}; account created ${me.timecreated ? new Date(me.timecreated * 1000).toISOString().slice(0, 10) : 'unknown (profile private?)'}`);
  if (dated.length) console.log(`Earliest friendship ${new Date(dated[0].friend_since * 1000).toISOString().slice(0, 10)}, latest ${new Date(dated.at(-1).friend_since * 1000).toISOString().slice(0, 10)}`);
  await playtime();
})().catch(e => { console.error(e.message); process.exit(1); });
