#!/usr/bin/env node
// Meta Quest is a source plugin now (sources/meta-quest.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js meta-quest [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('meta-quest', opts);
