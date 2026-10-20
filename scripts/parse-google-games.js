#!/usr/bin/env node
// Google Play Games is a source plugin now (sources/google-games.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js google-games [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('google-games', opts);
