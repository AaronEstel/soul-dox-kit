#!/usr/bin/env node
// Voice calls and streams, from the Discord data package's analytics events (Activity/analytics, ~3 GB).
// Each time the owner leaves a voice channel or call, Discord logs `leave_voice_channel`: the server and channel
// (or the DM), how long they were in it, and the most people in it at once (not who). Each Go Live stream they
// watched or gave ends with `video_stream_ended` (context "stream", participant_type streamer or receiver).
//
// The package is too big to read whole, so this streams it and saves
//   _raw/discord/voice-sessions.json   { calls: [...], streams: [...] }
// which sources/discord-voice.js turns into day lines, then runs that plugin.
//
// Usage: node scripts/parse-discord-voice.js [--dry|--check]

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { RAW } = require('./lib/paths');

const ACTIVITY = path.join(RAW, 'discord/extracted/Activity/analytics');
const OUT = path.join(RAW, 'discord/voice-sessions.json');
const ts = (s) => Date.parse(String(s || '').replace(/"/g, ''));
const num = (v) => (v == null || v === '' ? null : Number(v));

async function main() {
  const calls = [], streams = [], seen = new Set();
  for (const f of fs.readdirSync(ACTIVITY).filter((f) => f.endsWith('.json'))) {
    const rl = readline.createInterface({ input: fs.createReadStream(path.join(ACTIVITY, f)), crlfDelay: Infinity });
    for await (const line of rl) {
      const call = line.includes('"leave_voice_channel"'), stream = !call && line.includes('"video_stream_ended"');
      if (!call && !stream) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      const end = ts(j.timestamp);
      if (isNaN(end) || seen.has(j.event_id)) continue;
      seen.add(j.event_id);
      if (j.event_type === 'leave_voice_channel') {
        const ms = num(j.duration) || 0;
        calls.push({ id: j.event_id, start: new Date(end - ms).toISOString(), end: new Date(end).toISOString(), ms,
          guild_id: j.guild_id || null, channel_id: j.channel_id || null, channel_type: num(j.channel_type),
          max_people: num(j.max_voice_state_count), video: !!j.video_enabled });
      } else if (j.event_type === 'video_stream_ended' && j.context === 'stream') {
        const sec = num(j.duration) || 0;
        streams.push({ id: j.event_id, start: new Date(end - sec * 1000).toISOString(), end: new Date(end).toISOString(), sec,
          role: j.participant_type === 'streamer' ? 'streamer' : 'viewer', guild_id: j.guild_id || null, channel_id: j.channel_id || null,
          app: j.stream_application_name || null, max_viewers: num(j.max_viewers) });
      }
    }
  }
  const byStart = (a, b) => a.start.localeCompare(b.start);
  calls.sort(byStart); streams.sort(byStart);
  fs.writeFileSync(OUT, JSON.stringify({ calls, streams }, null, 1));
  const span = calls.length ? `${calls[0].start.slice(0, 10)} to ${calls.at(-1).end.slice(0, 10)}` : 'none';
  const hours = Math.round(calls.reduce((s, c) => s + c.ms, 0) / 36e5);
  console.log(`${calls.length} calls (${hours} h, ${span}), ${streams.length} streams`);
  require('./run-source').run('discord-voice', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
}

main().catch((e) => { console.error(e); process.exit(1); });
