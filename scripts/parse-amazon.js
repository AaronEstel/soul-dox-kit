#!/usr/bin/env node
// Amazon is a source plugin now (sources/amazon.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js amazon [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('amazon', opts);
