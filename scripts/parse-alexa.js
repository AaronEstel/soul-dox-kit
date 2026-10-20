#!/usr/bin/env node
// Alexa is a source plugin now (sources/alexa.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js alexa [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('alexa', opts);
