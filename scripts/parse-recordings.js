#!/usr/bin/env node
// Voice recordings is a source plugin now (sources/recordings.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js recordings [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('recordings', opts);
