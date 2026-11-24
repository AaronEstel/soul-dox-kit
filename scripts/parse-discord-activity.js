#!/usr/bin/env node
// What the owner did in Discord besides writing, from the data package's analytics events (Activity/analytics,
// several GB): the app being opened, servers and channels looked at, servers joined, reactions added. Many days on
// Discord have no message of the owner's, and these are all the package says of them.
//
// The package is too big to read whole, so this streams it and saves
//   _raw/discord/activity.json   { opens: [[ms, device]], servers: [[ms, guild id]], channels: [[ms, channel id, guild id]],
//                                  joins: [[ms, guild id, how]], reactions: [[ms, channel id, guild id, emoji]] }
// which sources/discord-activity.js turns into day lines, then runs that plugin.
//
// Usage: node scripts/parse-discord-activity.js [--dry|--check]

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { RAW } = require('./lib/paths');

const ACTIVITY = path.join(RAW, 'discord/extracted/Activity/analytics');
const OUT = path.join(RAW, 'discord/activity.json');
const ts = (s) => Date.parse(String(s || '').replace(/"/g, ''));
const WANT = ['"session_start"', '"guild_viewed"', '"channel_opened"', '"guild_joined"', '"accepted_instant_invite"', '"add_reaction"'];
// "Android", "iOS" -> phone; "Windows", "Mac OS X", "Linux" -> PC; a browser stays "web"
const device = (j) => { const os = String(j.os || '').toLowerCase(), b = String(j.browser || '').toLowerCase(); return /android|ios/.test(os) ? 'phone' : /discord client|electron/.test(b) || !b ? (os ? 'PC' : null) : 'web'; };

async function main() {
  const out = { opens: [], servers: [], channels: [], joins: [], reactions: [] };
  const seen = new Set();
  for (const f of fs.readdirSync(ACTIVITY).filter((f) => f.endsWith('.json'))) {
    const rl = readline.createInterface({ input: fs.createReadStream(path.join(ACTIVITY, f)), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!WANT.some((w) => line.includes(w))) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      const at = ts(j.timestamp);
      if (isNaN(at) || (j.event_id && seen.has(j.event_id))) continue;
      if (j.event_id) seen.add(j.event_id);
      const guild = j.guild_id || j.guild ? String(j.guild_id || j.guild) : null, channel = j.channel_id || j.channel ? String(j.channel_id || j.channel) : null;
      if (j.event_type === 'session_start') out.opens.push([at, device(j)]);
      else if (j.event_type === 'guild_viewed' && guild) out.servers.push([at, guild]);
      else if (j.event_type === 'channel_opened' && channel) out.channels.push([at, channel, guild]);
      else if ((j.event_type === 'guild_joined' || j.event_type === 'accepted_instant_invite') && guild) out.joins.push([at, guild, j.event_type === 'guild_joined' ? String(j.join_type || j.join_method || 'joined') : 'invite']);
      else if (j.event_type === 'add_reaction') out.reactions.push([at, channel, guild, j.emoji_name || null]);
    }
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a[0] - b[0]);
  console.log(Object.entries(out).map(([k, v]) => `${v.length} ${k}`).join(', '));
  if (process.argv.includes('--dry') || process.argv.includes('--check')) return;
  fs.writeFileSync(OUT, JSON.stringify(out));
  require('./run-source').run('discord-activity', {});
}
main();
