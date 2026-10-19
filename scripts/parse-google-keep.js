#!/usr/bin/env node
// Google Keep is a source plugin now (sources/google-keep.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js google-keep [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('google-keep', opts);
