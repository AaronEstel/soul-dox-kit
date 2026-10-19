#!/usr/bin/env node
// Instagram is a source plugin now (sources/instagram.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js instagram [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('instagram', opts);
