#!/usr/bin/env node
// Phone downloads is a source plugin now (sources/phone-downloads.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js phone-downloads [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('phone-downloads', opts);
