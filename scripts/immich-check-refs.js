#!/usr/bin/env node
// Check all timeline/memory/people files for Immich asset IDs that have been
// superseded by duplicate resolution. Prints a list of files + lines to update.
// Does NOT modify files — just reports. Patch manually or pipe to a fix script.
//
// Usage: node scripts/immich-check-refs.js

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const MAP_PATH = path.join(ROOT, 'meta/immich-map.json');

if (!fs.existsSync(MAP_PATH)) {
  console.log('No immich-map.json found — nothing to check yet.');
  process.exit(0);
}

const map = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
const deletedIds = map.deletedDuplicates || {};

if (Object.keys(deletedIds).length === 0) {
  console.log('No deleted duplicate IDs recorded — nothing to check.');
  process.exit(0);
}

console.log(`Checking for ${Object.keys(deletedIds).length} deleted asset ID(s)…\n`);

const SEARCH_DIRS = ['timeline', 'memory', 'people'];
const stale = []; // { file, line, lineNo, oldId, newId }

for (const dir of SEARCH_DIRS) {
  const dirPath = path.join(ROOT, dir);
  if (!fs.existsSync(dirPath)) continue;

  function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) { walk(p); continue; }
      if (!f.endsWith('.md')) continue;

      const lines = fs.readFileSync(p, 'utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        for (const [oldId, { keptId }] of Object.entries(deletedIds)) {
          if (lines[i].includes(oldId)) {
            stale.push({ file: p.slice(ROOT.length + 1), lineNo: i + 1, line: lines[i].trim(), oldId, newId: keptId });
          }
        }
      }
    }
  }
  walk(dirPath);
}

if (stale.length === 0) {
  console.log('No stale Immich references found.');
} else {
  console.log(`Found ${stale.length} stale reference(s):\n`);
  for (const { file, lineNo, line, oldId, newId } of stale) {
    console.log(`${file}:${lineNo}`);
    console.log(`  Line: ${line.slice(0, 100)}`);
    console.log(`  Replace: ${oldId}`);
    console.log(`  With:    ${newId}\n`);
  }
  process.exit(1); // non-zero so CI can catch it if desired
}
