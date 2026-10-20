#!/usr/bin/env node
// TikTok is a source plugin now (sources/tiktok.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js tiktok [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('tiktok', opts);
