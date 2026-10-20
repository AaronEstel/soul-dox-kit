#!/usr/bin/env node
// Grok (in the X archive) is a source plugin now (sources/grok.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js grok [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('grok', opts);
