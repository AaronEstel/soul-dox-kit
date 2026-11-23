#!/usr/bin/env node
// Keeps the text chats of voice channels current: the side-chat people type in while in a call (often while muted).
// The data package only lists channels the owner had posted in by the time it was made, and export-discord-media.js
// exports those once, so newer voice channels and newer messages would otherwise be missing.
// For each server in config.discord.voiceChatServers this asks Discord for its voice and stage channels (new ones
// included), exports their chats again in full with export-discord-media.js --channels (media already saved is
// reused), then reads them into the store (sources/discord.js).
//   node scripts/refresh-discord-voice-chats.js [--list]

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

let envDir = DATA;
while (!fs.existsSync(path.join(envDir, '.env')) && path.dirname(envDir) !== envDir) envDir = path.dirname(envDir);
const envText = fs.existsSync(path.join(envDir, '.env')) ? fs.readFileSync(path.join(envDir, '.env'), 'utf8') : '';
const TOKEN = (envText.match(/^DISCORD_TOKEN=(.*)$/m) || [])[1]?.trim();
if (!TOKEN) { console.error('DISCORD_TOKEN not found in .env'); process.exit(1); }
const SERVERS = ((config.discord || {}).voiceChatServers || []).map(String);
if (!SERVERS.length) { console.error('No servers listed: add discord.voiceChatServers (server ids) to soul-dox.config.js'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(p) {
  for (let i = 0; i < 6; i++) {
    const res = await fetch(`https://discord.com/api/v10${p}`, { headers: { Authorization: TOKEN } });
    if (res.status === 429) { const b = await res.json().catch(() => ({})); await sleep((b.retry_after || 2) * 1000 + 250); continue; }
    return res.ok ? res.json() : { error: res.status };
  }
  return { error: 429 };
}

(async () => {
  const ids = [];
  for (const gid of SERVERS) {
    await sleep(800);
    const chans = await get(`/guilds/${gid}/channels`);
    if (chans.error) { console.log(`${gid}: HTTP ${chans.error}, skipped`); continue; }
    // the API lists channels the account can't open too; those whose overwrites deny it are left to the exporter,
    // which reports them as "no access"
    const voice = chans.filter((c) => c.type === 2 || c.type === 13);
    console.log(`${gid}: ${voice.map((c) => c.name).join(', ') || 'no voice channels'}`);
    ids.push(...voice.map((c) => c.id));
  }
  if (process.argv.includes('--list') || !ids.length) return;
  const exp = spawnSync(process.execPath, [path.join(__dirname, 'export-discord-media.js'), `--channels=${ids.join(',')}`], { stdio: 'inherit' });
  if (exp.status !== 0) process.exit(exp.status || 1);
  spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'discord'], { stdio: 'inherit' });
})();
