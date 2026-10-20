#!/usr/bin/env node
// Claude.ai is a source plugin now (sources/claude.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js claude [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('claude', opts);
