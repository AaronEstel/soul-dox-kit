#!/usr/bin/env node
// Steam is a source plugin now (sources/steam.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js steam [--dry|--check]`.
const { run } = require('./run-source');
run('steam', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
