#!/usr/bin/env node
// Evernote is a source plugin now (sources/evernote.js; docs/plugins.md). Kept so older notes still work:
// the same as `node scripts/run-source.js evernote [--dry|--check]`.
const { run } = require('./run-source');
const opts = { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') };
run('evernote', opts);
