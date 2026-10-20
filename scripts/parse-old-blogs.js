#!/usr/bin/env node
// Old blogs is a source plugin now (sources/blogs.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js blogs [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('blogs', opts);
