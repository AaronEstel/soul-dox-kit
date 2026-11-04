#!/usr/bin/env node
// Export Discord channels using DiscordChatExporter CLI.
// Downloads chat logs (JSON) + all media (images, attachments) for every channel
// listed in the Discord data-export index.
//
// Setup:
//   1. Add DISCORD_TOKEN=<your user token> to .env
//      (Settings → Advanced → Enable developer mode, then grab token from DevTools Network tab)
//   2. Optionally add DISCORD_CLI=<path to DiscordChatExporter.Cli.exe> to .env
//      Default: looks for DiscordChatExporter.Cli.exe on PATH or common install locations
//   3. Run: node scripts/export-discord-media.js
//      Refresh particular channels (new ones too, which the data-export index doesn't know) with
//      --channels=<id>,<id>: each is exported again in full, reusing media already downloaded.
//      DiscordChatExporter's `guilds` and `channels --guild <id>` commands list the ids.
//
// Output: _raw/discord/media/<channelId>/  (JSON + media subfolder per channel)
// Progress: _raw/discord/export-progress.json  (resume-safe — rerun to continue)

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DATA, RAW } = require('./lib/paths');

// ── Config ────────────────────────────────────────────────────────────────────
// .env is gitignored, so a worktree of the data repo shares the main checkout's, a few folders up
let envDir = DATA;
while (!fs.existsSync(path.join(envDir, '.env')) && path.dirname(envDir) !== envDir) envDir = path.dirname(envDir);
const ENV_PATH = path.join(envDir, '.env');
const INDEX_PATH = path.join(RAW, 'discord/extracted/Messages/index.json');
const OUTPUT_DIR = path.join(RAW, 'discord/media');
const PROGRESS_PATH = path.join(RAW, 'discord/export-progress.json');

// Delay between every channel export (ms). 2s is conservative but adds up to
// ~4 min for 119 channels, which looks nothing like automated scraping.
const DELAY_MS = 2000;

// Every N channels, take a longer break to further reduce automation fingerprint.
const LONG_PAUSE_EVERY = 20;
const LONG_PAUSE_MS = 15000;

// Channels to skip (low-signal or unknown)
const SKIP_NAMES = ['None', 'Unknown channel', 'Unknown Participant'];

// ── Load .env ─────────────────────────────────────────────────────────────────
const env = {};
if (fs.existsSync(ENV_PATH)) {
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
}

const TOKEN = env.DISCORD_TOKEN;
if (!TOKEN) {
  console.error('Error: DISCORD_TOKEN not found in .env');
  console.error('Add this line to .env:  DISCORD_TOKEN=your_token_here');
  console.error('');
  console.error('To get your Discord user token:');
  console.error('  1. Open Discord in browser, open DevTools (F12)');
  console.error('  2. Go to Network tab, send any message');
  console.error('  3. Find a request to discord.com/api, check Authorization header');
  process.exit(1);
}

// Find DiscordChatExporter CLI
function findCli() {
  const candidates = [
    env.DISCORD_CLI,
    'DiscordChatExporter.Cli.exe',
    'DiscordChatExporter.Cli',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'DiscordChatExporter', 'DiscordChatExporter.Cli.exe'),
    path.join(process.env.USERPROFILE || '', 'scoop', 'apps', 'discord-chat-exporter-cli', 'current', 'DiscordChatExporter.Cli.exe'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      const result = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
      if (result.status === 0 || result.stdout) return candidate;
    } catch {}
  }
  return null;
}

const CLI = findCli();
if (!CLI) {
  console.error('Error: DiscordChatExporter CLI not found.');
  console.error('Download from: https://github.com/Tyrrrz/DiscordChatExporter/releases');
  console.error('Or set DISCORD_CLI=/path/to/DiscordChatExporter.Cli.exe in .env');
  process.exit(1);
}
console.log(`Using CLI: ${CLI}`);

// ── Load channel index ────────────────────────────────────────────────────────
const DMS_ONLY = process.argv.includes('--dms-only');

const index = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
const ONLY = (process.argv.find((a) => a.startsWith('--channels=')) || '').slice(11).split(',').filter(Boolean);
const channels = ONLY.length
  ? ONLY.map((id) => ({ id, name: index[id] || `channel ${id}` }))
  : Object.entries(index)
    .filter(([, name]) => !SKIP_NAMES.includes(name))
    .filter(([, name]) => !DMS_ONLY || name.startsWith('Direct Message with'))
    .map(([id, name]) => ({ id, name }));

const modeLabel = DMS_ONLY ? ' (DMs only)' : '';
console.log(`Channels in index: ${Object.keys(index).length} total, ${channels.length} to export${modeLabel}`);

// ── Load progress ─────────────────────────────────────────────────────────────
let progress = {};
if (fs.existsSync(PROGRESS_PATH)) {
  progress = JSON.parse(fs.readFileSync(PROGRESS_PATH, 'utf8'));
}

const done = Object.values(progress).filter(s => s === 'done').length;
const failed = Object.values(progress).filter(s => s === 'failed').length;
const remaining = channels.length - done - failed;
const estMin = Math.ceil((remaining * DELAY_MS + Math.floor(remaining / LONG_PAUSE_EVERY) * LONG_PAUSE_MS) / 60000);
console.log(`Progress: ${done} done, ${failed} failed, ${remaining} remaining (est. ~${estMin} min)\n`);

// ── Export channels ───────────────────────────────────────────────────────────
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function saveProgress() {
  fs.writeFileSync(PROGRESS_PATH, JSON.stringify(progress, null, 2));
}

let exported = 0, skipped = 0, errors = 0;

for (const { id, name } of channels) {
  if (progress[id] === 'done' && !ONLY.length) {
    skipped++;
    continue;
  }

  const channelDir = path.join(OUTPUT_DIR, id);
  fs.mkdirSync(channelDir, { recursive: true });

  const label = `[${exported + skipped + errors + 1}/${channels.length}] ${name} (${id})`;
  process.stdout.write(`${label} ... `);

  const result = spawnSync(CLI, [
    'export',
    '--token', TOKEN,
    '--channel', id,
    '--output', channelDir,
    '--format', 'Json',
    '--media',
    '--reuse-media',
  ], {
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });

  if (result.status === 0) {
    progress[id] = 'done';
    exported++;
    console.log('OK');
  } else {
    // Check if it's just "channel not accessible" (403/404) vs real error
    const stderr = result.stderr || '';
    const stdout = result.stdout || '';
    const inaccessible = /403|404|not found|no longer accessible/i.test(stderr + stdout);
    if (inaccessible) {
      progress[id] = 'done';  // treat as done — no access, nothing to download
      exported++;
      console.log('skipped (no access)');
    } else {
      progress[id] = 'failed';
      errors++;
      console.log(`FAILED (exit ${result.status})`);
      if (result.stderr) console.error('  ' + result.stderr.slice(0, 200));
    }
  }

  saveProgress();

  const processed = exported + errors;

  // Long break every N channels
  if (processed % LONG_PAUSE_EVERY === 0 && processed > 0) {
    console.log(`  (${LONG_PAUSE_MS / 1000}s pause every ${LONG_PAUSE_EVERY} channels)`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LONG_PAUSE_MS);
  } else {
    // Standard delay between every channel
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, DELAY_MS);
  }
}

console.log('\n─────────────────────────────────────');
console.log(`Exported: ${exported}`);
console.log(`Already done (skipped): ${skipped}`);
console.log(`Failed: ${errors}`);
console.log(`Output: ${OUTPUT_DIR}`);
if (errors > 0) {
  console.log('\nFailed channels saved in export-progress.json — rerun to retry.');
}
