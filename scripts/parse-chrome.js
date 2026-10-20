#!/usr/bin/env node
// Chrome history is a source plugin now (sources/chrome.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js chrome [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('chrome', opts);
