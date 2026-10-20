#!/usr/bin/env node
// Old documents is a source plugin now (sources/documents.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js documents [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('documents', opts);
