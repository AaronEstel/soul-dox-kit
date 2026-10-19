#!/usr/bin/env node
// The encrypted-chat download from Messenger is a source plugin now (sources/messenger-e2ee.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js messenger-e2ee [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('messenger-e2ee', opts);
