#!/usr/bin/env node
// Google Calendar is a source plugin now (sources/google-calendar.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js google-calendar [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('google-calendar', opts);
