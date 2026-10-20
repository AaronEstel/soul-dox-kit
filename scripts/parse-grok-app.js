#!/usr/bin/env node
// The Grok app is a source plugin now (sources/grok-app.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js grok-app [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('grok-app', opts);
