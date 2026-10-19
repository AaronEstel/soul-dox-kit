#!/usr/bin/env node
// Steam Web API extras the browser scrape couldn't get: the friends list with "friends since" dates,
// friends' current display names, and the account's creation date.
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
})().catch(e => { console.error(e.message); process.exit(1); });
