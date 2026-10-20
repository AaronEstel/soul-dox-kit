#!/usr/bin/env node
// Phone app installs is a source plugin now (sources/phone-apps.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js phone-apps [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('phone-apps', opts);
