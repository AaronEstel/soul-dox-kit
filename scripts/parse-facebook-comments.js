#!/usr/bin/env node
// Facebook comments and reactions is a source plugin now (sources/facebook-comments.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js facebook-comments [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('facebook-comments', opts);
