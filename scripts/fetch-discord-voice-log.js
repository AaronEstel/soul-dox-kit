#!/usr/bin/env node
// Copies the voice log that scripts/discord_voice_bot.py writes on another machine into _raw/discord/voice-log/,
// then reads it into the store (sources/discord-voice-log.js). Where it is: config.discord.voiceLog
//   { ssh: 'user@host', key: '~/.ssh/id_ed25519' (optional), dir: '.local/share/souldox/discord-voice' }
// Leave ssh out when the bot runs on this machine and dir is a local folder.
//   node scripts/fetch-discord-voice-log.js [--no-read]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');

const cfg = (config.discord || {}).voiceLog;
if (!cfg || !cfg.dir) { console.error('No discord.voiceLog in soul-dox.config.js'); process.exit(1); }
const OUT = path.join(RAW, 'discord', 'voice-log');
fs.mkdirSync(OUT, { recursive: true });
const home = (p) => p.replace(/^~(?=[\\/])/, os.homedir());

if (cfg.ssh) {
  const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ...(cfg.key ? ['-i', home(cfg.key)] : [])];
  // only the month files, so nothing else in the folder comes along
  const r = spawnSync('scp', [...ssh, '-q', `${cfg.ssh}:${cfg.dir.replace(/\/$/, '')}/*.jsonl`, OUT], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`scp from ${cfg.ssh} failed`); process.exit(1); }
} else {
  for (const f of fs.readdirSync(home(cfg.dir)).filter((f) => f.endsWith('.jsonl'))) fs.copyFileSync(path.join(home(cfg.dir), f), path.join(OUT, f));
}
// the messages the bot logs once it has the Message Content intent: into _raw/discord/extra/, where the Discord
// readers find them (lib/discord-full.js)
const EXTRA = path.join(RAW, 'discord', 'extra');
if (cfg.ssh) {
  const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ...(cfg.key ? ['-i', home(cfg.key)] : [])];
  const has = spawnSync('ssh', [...ssh, cfg.ssh, `ls ${cfg.dir.replace(/\/$/, '')}/messages/*.jsonl`], { encoding: 'utf8' });
  for (const remote of (has.status === 0 ? has.stdout.split(/\s+/).filter(Boolean) : [])) {
    fs.mkdirSync(EXTRA, { recursive: true });
    spawnSync('scp', [...ssh, '-q', `${cfg.ssh}:${remote}`, path.join(EXTRA, `bot-${path.posix.basename(remote)}`)], { stdio: 'inherit' });
  }
} else {
  const dir = path.join(home(cfg.dir), 'messages');
  if (fs.existsSync(dir)) { fs.mkdirSync(EXTRA, { recursive: true }); for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) fs.copyFileSync(path.join(dir, f), path.join(EXTRA, `bot-${f}`)); }
}
const botMessages = fs.existsSync(EXTRA) && fs.readdirSync(EXTRA).some((f) => f.startsWith('bot-'));
const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.jsonl'));
console.log(`voice log: ${files.length} month file${files.length === 1 ? '' : 's'} in ${path.relative(RAW, OUT)}`);

if (!process.argv.includes('--no-read')) {
  if (botMessages) spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'discord'], { stdio: 'inherit' });
  spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'discord-voice-log'], { stdio: 'inherit' });
}
