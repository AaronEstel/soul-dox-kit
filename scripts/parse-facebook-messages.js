#!/usr/bin/env node
// Messenger is a source plugin now (sources/messenger.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js messenger [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('messenger', opts);
