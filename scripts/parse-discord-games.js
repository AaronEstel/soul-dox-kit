#!/usr/bin/env node
// Games Discord saw running, from the data package's analytics events (Activity/analytics, ~3 GB).
// Discord logs a `running_game_heartbeat` every 5 minutes while it detects a game, whether or not
// activity sharing is on; each carries the game, its store and the time since the last beat.
// The package seems to keep about six months of them (Nov 2025 – May 2026 in the May 2026 export).
//
// The package is too big to read whole, so this streams it and saves:
//   _raw/discord/game-sessions.json   one row per session: { game, store, start, end, minutes }
//   _raw/discord/game-days.json       { day: { game: ms } }, which sources/discord-games.js turns into
//                                     "- **Discord: games running**: ARC Raiders 3h 40m, Overwatch 45m"
// Days are UTC like the other parsers. "Running" is not "playing": a game left open counts too.
// Rerunnable: an existing games line for a day is replaced with the new totals.
//
// Usage: node scripts/parse-discord-games.js [--dry|--check]

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { DATA } = require('./lib/paths');

function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const RAW = findRaw();
const ACTIVITY = path.join(RAW, 'discord/extracted/Activity/analytics');
const SESSIONS = path.join(RAW, 'discord/game-sessions.json');
const DAYS = path.join(RAW, 'discord/game-days.json');
const BEAT = 5 * 60e3;

const ts = (s) => Date.parse(String(s || '').replace(/"/g, ''));

async function readBeats() {
  const beats = [];
  for (const f of fs.readdirSync(ACTIVITY).filter((f) => f.endsWith('.json'))) {
    const rl = readline.createInterface({ input: fs.createReadStream(path.join(ACTIVITY, f)), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.includes('running_game_heartbeat')) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.event_type !== 'running_game_heartbeat' || !j.game_name) continue;
      const dur = j.duration_tracked_ms == null ? null : Number(j.duration_tracked_ms);
      beats.push({ at: ts(j.timestamp), game: j.game_name, store: j.game_distributor || null, session: j.game_session_id || `${j.game_name}@${j.client_heartbeat_session_id}`, dur });
    }
  }
  return beats.filter((b) => !isNaN(b.at));
}

// Older beats don't say how long they cover: use the gap since the session's previous beat, at most 5 minutes.
function withDurations(beats) {
  const bySession = new Map();
  for (const b of beats) (bySession.get(b.session) || bySession.set(b.session, []).get(b.session)).push(b);
  const sessions = [];
  for (const list of bySession.values()) {
    list.sort((a, b) => a.at - b.at);
    list.forEach((b, i) => { if (b.dur == null || isNaN(b.dur)) b.dur = i ? Math.min(b.at - list[i - 1].at, BEAT) : 0; b.dur = Math.min(Math.max(b.dur, 0), 2 * BEAT); });
    const minutes = Math.round(list.reduce((s, b) => s + b.dur, 0) / 60e3);
    sessions.push({ game: list[0].game, store: list[0].store, start: new Date(list[0].at - list[0].dur).toISOString(), end: new Date(list[list.length - 1].at).toISOString(), minutes });
  }
  return sessions.sort((a, b) => a.start.localeCompare(b.start));
}

async function main() {
  const beats = await readBeats();
  const sessions = withDurations(beats);
  fs.writeFileSync(SESSIONS, JSON.stringify(sessions, null, 1));
  const days = {}; // date -> game -> ms
  for (const b of beats) {
    const d = new Date(b.at).toISOString().slice(0, 10);
    (days[d] ||= {})[b.game] = (days[d][b.game] || 0) + b.dur;
  }
  fs.writeFileSync(DAYS, JSON.stringify(days, null, 1));
  const span = sessions.length ? `${sessions[0].start.slice(0, 10)} to ${sessions[sessions.length - 1].end.slice(0, 10)}` : 'none';
  console.log(`${beats.length} heartbeats, ${sessions.length} sessions, ${span}`);
  // the day lines come from the source plugin, which reads what was just saved
  require('./run-source').run('discord-games', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
}

main().catch((e) => { console.error(e); process.exit(1); });
