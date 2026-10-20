#!/usr/bin/env node
// Kindle and Audible is a source plugin now (sources/kindle.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js kindle [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('kindle', opts);
