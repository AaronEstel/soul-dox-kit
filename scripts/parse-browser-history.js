#!/usr/bin/env node
// Browser history is a source plugin now (sources/browser-history.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js browser-history [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('browser-history', opts);
