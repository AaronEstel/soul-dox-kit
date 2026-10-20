#!/usr/bin/env node
// Xbox is a source plugin now (sources/xbox.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js xbox [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('xbox', opts);
