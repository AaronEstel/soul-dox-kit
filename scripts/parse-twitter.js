#!/usr/bin/env node
// Twitter is a source plugin now (sources/twitter.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js twitter [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('twitter', opts);
