#!/usr/bin/env node
// Facebook profile updates is a source plugin now (sources/facebook-activity.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js facebook-activity [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('facebook-activity', opts);
