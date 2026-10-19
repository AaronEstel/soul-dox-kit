#!/usr/bin/env node
// Games Discord saw running, from the data package's analytics events (Activity/analytics, ~3 GB).
// Discord logs a `running_game_heartbeat` every 5 minutes while it detects a game, whether or not
// activity sharing is on; each carries the game, its store and the time since the last beat.
// The package seems to keep about six months of them (Nov 2025 – May 2026 in the May 2026 export).
//
// Writes:
//   _raw/discord/game-sessions.json   one row per session: { game, store, start, end, minutes }
//   timeline/daily/YYYY-MM-DD.md      "- **Discord: games running**: ARC Raiders 3h 40m, Overwatch 45m"
// Days are UTC like the other parsers. "Running" is not "playing": a game left open counts too.
// Rerunnable: an existing games line for a day is replaced with the new totals.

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
const SRC = '_raw/discord/game-sessions.json';
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const LABEL = '**Discord: games running**';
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

const fmt = (ms) => {
  const m = Math.round(ms / BEAT) * 5;
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
};

function writeDay(date, line) {
  const file = path.join(TIMELINE_DIR, `${date}.md`);
  if (!fs.existsSync(file)) { fs.writeFileSync(file, `# ${date}\n\n## Events\n${line}\n`); return 'created'; }
  const md = fs.readFileSync(file, 'utf8');
  const lines = md.split('\n');
  const i = lines.findIndex((l) => l.startsWith(`- ${LABEL}`));
  if (i >= 0) {
    if (lines[i] === line) return 'skipped';
    lines[i] = line;
    fs.writeFileSync(file, lines.join('\n'));
    return 'updated';
  }
  const at = md.search(/\n## Notes\b/);
  fs.writeFileSync(file, at < 0 ? md.trimEnd() + '\n' + line + '\n' : md.slice(0, at).trimEnd() + '\n' + line + '\n' + md.slice(at));
  return 'updated';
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
  const tally = { created: 0, updated: 0, skipped: 0 };
  for (const d of Object.keys(days).sort()) {
    const games = Object.entries(days[d]).filter(([, ms]) => ms >= BEAT / 2).sort((a, b) => b[1] - a[1]);
    if (!games.length) continue;
    // 12+ hours in a day is a game left open, not played
    const line = `- ${LABEL}: ${games.map(([g, ms]) => `${g} ${fmt(ms)}${ms >= 12 * 3600e3 ? ' (left open)' : ''}`).join(', ')} — *Source: ${SRC}*`;
    for (let i = 0; ; i++) {
      try { tally[writeDay(d, line)]++; break; } catch (e) { if (i >= 4) throw e; } // Windows: transient UNKNOWN
    }
  }
  const span = sessions.length ? `${sessions[0].start.slice(0, 10)} to ${sessions[sessions.length - 1].end.slice(0, 10)}` : 'none';
  console.log(`${beats.length} heartbeats, ${sessions.length} sessions, ${span}`);
  console.log(`Created: ${tally.created}, Updated: ${tally.updated}, Skipped: ${tally.skipped}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
