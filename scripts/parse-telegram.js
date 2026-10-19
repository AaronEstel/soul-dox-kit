#!/usr/bin/env node
// Telegram is a source plugin now (sources/telegram.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js telegram [--dry|--check]`.
const { run } = require('./run-source');
run('telegram', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
