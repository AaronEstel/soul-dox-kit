#!/usr/bin/env node
// Google Voice is a source plugin now (sources/google-voice.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js google-voice [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('google-voice', opts);
