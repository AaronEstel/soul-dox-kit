#!/usr/bin/env node
// Texts and calls is a source plugin now (sources/texts.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js texts [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('texts', opts);
