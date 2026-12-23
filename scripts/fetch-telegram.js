#!/usr/bin/env node
// Telegram messages since the last export, through Telegram's own API: runs scripts/fetch_telegram.py (Telethon)
// with the archive's folders and keys, then reads the result into the store. Telegram allows a client of your own
// on your own account; this one only reads, once a day, and only private chats and private groups.
//
// Set up once:
//   1. my.telegram.org → API development tools → create an application. Put its api_id and api_hash in the data
//      repo's .env as TELEGRAM_API_ID and TELEGRAM_API_HASH.
//   2. pip install telethon
//   3. node scripts/fetch-telegram.js --auth     asks for your phone number, the code Telegram sends you, and the
//      two-step password if you set one. The login it keeps (.telegram.session in the data repo, beside .env) is as
//      good as your account: it is not in _raw/, so it isn't backed up or committed, and shouldn't be.
//
// Usage: node scripts/fetch-telegram.js [--auth] [--dry] [--no-read]
// To sign this client out later: Telegram → Settings → Devices.

const path = require('path');
const { spawnSync } = require('child_process');
const { MAIN, RAW } = require('./lib/paths');
const { env } = require('./lib/upkeep');

const args = process.argv.slice(2);
const python = env().SOULDOX_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const r = spawnSync(python, [path.join(__dirname, 'fetch_telegram.py'), path.join(RAW, 'telegram'), path.join(MAIN, '.telegram'), ...args.filter((a) => a === '--auth' || a === '--dry')],
  { stdio: 'inherit', env: { ...process.env, TELEGRAM_API_ID: env().TELEGRAM_API_ID || '', TELEGRAM_API_HASH: env().TELEGRAM_API_HASH || '', PYTHONIOENCODING: 'utf-8' } });
if (r.error) { console.error(`couldn't run ${python}: ${r.error.message}`); process.exit(1); }
if (r.status !== 0) process.exit(r.status || 1);
if (!args.includes('--auth') && !args.includes('--dry') && !args.includes('--no-read')) {
  process.exit(spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'telegram'], { stdio: 'inherit' }).status || 0);
}
