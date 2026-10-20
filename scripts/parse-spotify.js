#!/usr/bin/env node
// Spotify listening is a source plugin now (sources/spotify.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js spotify [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('spotify', opts);
