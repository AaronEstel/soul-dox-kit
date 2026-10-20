#!/usr/bin/env node
// The old phone's adb backup is a source plugin now (sources/adb-backup.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js adb-backup [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('adb-backup', opts);
