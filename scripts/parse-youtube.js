#!/usr/bin/env node
// YouTube history is a source plugin now (sources/youtube.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js youtube [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('youtube', opts);
