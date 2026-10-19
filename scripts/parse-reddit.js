#!/usr/bin/env node
// Reddit is a source plugin now (sources/reddit.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js reddit [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('reddit', opts);
