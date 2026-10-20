#!/usr/bin/env node
// Netflix is a source plugin now (sources/netflix.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js netflix [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('netflix', opts);
