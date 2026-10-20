#!/usr/bin/env node
// ChatGPT is a source plugin now (sources/chatgpt.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js chatgpt [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('chatgpt', opts);
