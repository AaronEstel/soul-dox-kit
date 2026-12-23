#!/usr/bin/env node
// Fill in Xbox achievements that xbox.com refuses to serve to a browser (older Xbox 360 titles), using
// OpenXBL (https://xbl.io), a third-party proxy for Xbox Live. Needs OPENXBL_API_KEY in .env.
// Reads _raw/xbox/xbox-profile.json, fetches each title listed in `missingDetail`, saves the raw
// responses to _raw/xbox/openxbl/<titleId>.json, and merges the unlocked achievements into the
// profile file's `achievements` map. Then re-run parse-xbox.js.
//   node scripts/fetch-openxbl.js            fetch everything still missing
//   node scripts/fetch-openxbl.js --probe    fetch one title and print the response shape only
//   node scripts/fetch-openxbl.js --minutes  fetch total minutes played for every title
//   node scripts/fetch-openxbl.js --refresh  bring the profile up to date without the browser: the titles played
//                                            since it was saved, their achievements, and how many minutes each was
//                                            played since (_raw/xbox/playtime.jsonl). A handful of requests; made
//                                            to run daily, when the minutes are a day's play.

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

// _raw/ and .env live in the main checkout; from a worktree look upward for them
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
const KEY = process.env.OPENXBL_API_KEY;
if (!KEY) { console.error('OPENXBL_API_KEY missing from .env'); process.exit(1); }

const XBOX = path.join(findUp('_raw'), 'xbox');
const PROFILE = path.join(XBOX, 'xbox-profile.json');
const OUT = path.join(XBOX, 'openxbl');
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'https://api.xbl.io/v2';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function api(p) {
  const r = await fetch(BASE + p, { headers: { 'X-Authorization': KEY, 'Accept-Language': 'en-US', Accept: 'application/json' } });
  const remaining = r.headers.get('x-ratelimit-remaining');
  if (!r.ok) throw new Error(`${p.replace(/\/\d{10,}/g, '/<id>')} → HTTP ${r.status}`);
  const json = await r.json();
  return { body: json && json.content !== undefined ? json.content : json, remaining };  // OpenXBL wraps responses in { content }
}

// Total minutes played per title (Xbox One/Series/PC titles track it; Xbox 360 titles don't).
// POST /v2/player/stats with the MinutesPlayed stat, in batches. Saved into each title as `minutesPlayed`.
async function fetchMinutes(profile, xuid) {
  const ids = profile.titles.map(t => String(t.titleId));
  const found = {};
  for (let i = 0; i < ids.length; i += 40) {
    const r = await fetch(BASE + '/player/stats', { method: 'POST', headers: { 'X-Authorization': KEY, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ xuids: [xuid], stats: ids.slice(i, i + 40).map(id => ({ name: 'MinutesPlayed', titleId: id })) }) });
    if (!r.ok) { console.log(`batch ${i / 40 + 1}: HTTP ${r.status}`); continue; }
    const j = await r.json();
    for (const c of (j.content || j).statlistscollection || []) for (const s of c.stats || []) if (s.value != null) found[s.titleid] = Number(s.value);
    await sleep(1500);
  }
  fs.writeFileSync(path.join(OUT, 'minutes-played.json'), JSON.stringify(found, null, 1));
  for (const t of profile.titles) if (found[String(t.titleId)] != null) t.minutesPlayed = found[String(t.titleId)];
  fs.writeFileSync(PROFILE, JSON.stringify(profile, null, 1));
  const withTime = profile.titles.filter(t => t.minutesPlayed > 0);
  console.log(`Minutes played for ${withTime.length} titles, ${Math.round(withTime.reduce((a, t) => a + t.minutesPlayed, 0) / 60)} hours in all.`);
}

const unlockedOf = (list) => list
  .filter(a => a.unlocked || a.progressState === 'Achieved')
  .map(a => ({ name: a.name, desc: a.description || '', time: a.timeUnlocked || (a.progression && a.progression.timeUnlocked), gs: a.gamerscore ?? (((a.rewards || []).find(x => x.type === 'Gamerscore') || {}).value) }));

// The titles played since the profile was last saved: their entry in the list, their achievements, and the minutes
// played since (the difference between Xbox's running totals then and now).
async function refresh(profile, xuid) {
  const now = new Date().toISOString();
  const since = profile.refreshedAt || profile.exportedAt;
  const fresh = ((await api('/player/titleHistory')).body.titles) || [];
  if (!fresh.length) throw new Error('OpenXBL gave no titles');
  const old = new Map(profile.titles.map(t => [String(t.titleId), t]));
  const played = fresh.filter(t => { const o = old.get(String(t.titleId)); return !o || ((t.titleHistory || {}).lastTimePlayed || '') > ((o.titleHistory || {}).lastTimePlayed || ''); });
  if (!played.length) { console.log(`Xbox: nothing played since ${String(since).slice(0, 10)}`); profile.refreshedAt = now; fs.writeFileSync(PROFILE, JSON.stringify(profile, null, 1)); return; }

  // minutes on record now, for the titles played (Xbox 360 titles have none)
  const minutes = {};
  for (let i = 0; i < played.length; i += 40) {
    const r = await fetch(BASE + '/player/stats', { method: 'POST', headers: { 'X-Authorization': KEY, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ xuids: [xuid], stats: played.slice(i, i + 40).map(t => ({ name: 'MinutesPlayed', titleId: String(t.titleId) })) }) });
    if (r.ok) { const j = await r.json(); for (const c of (j.content || j).statlistscollection || []) for (const s of c.stats || []) if (s.value != null) minutes[s.titleid] = Number(s.value); }
    await sleep(1500);
  }
  const rows = [];
  let achieved = 0;
  for (const t of played) {
    const id = String(t.titleId), o = old.get(id), total = minutes[id];
    // a title's minutes count from its last total; one never measured before has no "since"
    if (total != null && o && o.minutesPlayed != null && total > o.minutesPlayed) rows.push({ at: now, since, titleId: id, name: t.name, minutes: total - o.minutesPlayed, total, last_played: t.titleHistory.lastTimePlayed });
    else if (total != null && !o && total > 0) rows.push({ at: now, since, titleId: id, name: t.name, minutes: total, total, last_played: t.titleHistory.lastTimePlayed });
    const entry = { titleId: id, name: t.name, type: t.type, devices: t.devices, titleHistory: t.titleHistory, achievement: t.achievement, ...(total != null ? { minutesPlayed: total } : o && o.minutesPlayed != null ? { minutesPlayed: o.minutesPlayed } : {}) };
    if (o) Object.assign(o, entry); else profile.titles.push(entry);
    if (!(t.achievement && (t.achievement.currentAchievements || t.achievement.currentGamerscore))) continue;
    const is360 = (t.devices || []).includes('Xbox360');
    try {
      const { body } = await api(is360 ? `/achievements/x360/${xuid}/title/${id}` : `/achievements/player/${xuid}/${id}`);
      const list = body.achievements || (body.content && body.content.achievements) || [];
      const before = ((profile.achievements[id] || {}).unlocked || []).length;
      const un = unlockedOf(list);
      if (un.length >= before) { profile.achievements[id] = { name: t.name, platform: is360 ? 'Xbox360' : (t.devices || []).join('/'), total: list.length, unlocked: un, via: 'openxbl' }; achieved += un.length - before; }
    } catch (e) { console.log(`${t.name}: ${e.message}`); }
    await sleep(1500);
  }
  if (rows.length) fs.appendFileSync(path.join(XBOX, 'playtime.jsonl'), rows.map(r => `${JSON.stringify(r)}\n`).join(''));
  profile.refreshedAt = now;
  fs.writeFileSync(PROFILE, JSON.stringify(profile, null, 1));
  const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);
  console.log(`Xbox since ${String(since).slice(0, 10)}: ${played.length} titles played (${played.slice(0, 5).map(t => t.name).join(', ')}${played.length > 5 ? '…' : ''}); ${achieved} new achievements; minutes: ${rows.length ? rows.map(r => `${r.name} ${hm(r.minutes)}`).join(', ') : 'none measured'}`);
}

(async () => {
  const profile = JSON.parse(fs.readFileSync(PROFILE, 'utf8'));
  const acct = (await api('/account')).body;
  const xuid = (acct.profileUsers && acct.profileUsers[0] && acct.profileUsers[0].id) || acct.xuid;
  if (!xuid) throw new Error('could not read the account id from /account');
  if (process.argv.includes('--minutes')) return fetchMinutes(profile, xuid);
  if (process.argv.includes('--refresh')) return refresh(profile, xuid);

  const missing = (profile.missingDetail || []).filter(t => !profile.achievements[t.titleId]);
  if (!missing.length) { console.log('Nothing missing.'); return; }

  const probe = process.argv.includes('--probe');
  let filled = 0;
  for (const t of probe ? missing.slice(0, 1) : missing) {
    const is360 = (t.devices || []).includes('Xbox360');
    const p = is360 ? `/achievements/x360/${xuid}/title/${t.titleId}` : `/achievements/player/${xuid}/${t.titleId}`;
    try {
      const { body, remaining } = await api(p);
      fs.writeFileSync(path.join(OUT, `${t.titleId}.json`), JSON.stringify(body, null, 1));
      const list = body.achievements || (body.content && body.content.achievements) || [];
      if (probe) {
        console.log(t.name, '→ keys', Object.keys(body), '| items', list.length, '| item keys', list[0] ? Object.keys(list[0]) : '-', '| rate remaining', remaining);
        return;
      }
      const un = unlockedOf(list);
      profile.achievements[t.titleId] = { name: t.name, platform: is360 ? 'Xbox360' : (t.devices || []).join('/'), total: list.length, unlocked: un, via: 'openxbl' };
      filled++;
      console.log(`${t.name}: ${un.length} unlocked of ${list.length} (rate remaining ${remaining})`);
    } catch (e) {
      console.log(`${t.name}: ${e.message}`);
    }
    await sleep(1500);
  }
  if (!probe) {
    profile.missingDetail = (profile.missingDetail || []).filter(t => !profile.achievements[t.titleId]);
    fs.writeFileSync(PROFILE, JSON.stringify(profile, null, 1));
    console.log(`Filled ${filled}; still missing ${profile.missingDetail.length}.`);
  }
})().catch(e => { console.error(e.message); process.exit(1); });
