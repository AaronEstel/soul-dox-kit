#!/usr/bin/env node
// The Microsoft export is a source plugin now (sources/microsoft.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js microsoft [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('microsoft', opts);
