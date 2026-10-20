#!/usr/bin/env node
// Patreon is a source plugin now (sources/patreon.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js patreon [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('patreon', opts);
