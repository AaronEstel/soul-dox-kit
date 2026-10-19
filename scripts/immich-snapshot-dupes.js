#!/usr/bin/env node
// Snapshot current Immich duplicate groups to meta/immich-dupes-YYYY-MM-DD.json
// before resolving anything. Run this first, then resolve, then run
// immich-resolve-dupes.js to update meta/immich-map.json.
//
// Config via .env or environment:
//   IMMICH_URL=http://your-immich-host:2283
//   IMMICH_API_KEY=your-api-key

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { DATA } = require('./lib/paths');

// Load .env if present
const envFile = path.join(DATA, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m) process.env[m[1]] = m[2].trim();
  }
}

const IMMICH_URL = (process.env.IMMICH_URL || '').replace(/\/$/, '');
const API_KEY = process.env.IMMICH_API_KEY || '';

if (!IMMICH_URL || !API_KEY) {
  console.error('Missing IMMICH_URL or IMMICH_API_KEY. Set them in .env or environment.');
  process.exit(1);
}

function get(url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      headers: { 'x-api-key': API_KEY, 'Accept': 'application/json' }
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        if (res.statusCode >= 400) reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
        else resolve(JSON.parse(data));
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  console.log(`Connecting to ${IMMICH_URL}…`);

  const dupes = await get(`${IMMICH_URL}/api/duplicates`);

  if (!Array.isArray(dupes)) {
    console.error('Unexpected response:', JSON.stringify(dupes).slice(0, 200));
    process.exit(1);
  }

  console.log(`Found ${dupes.length} duplicate group(s)`);

  // Summarise
  let totalAssets = 0;
  for (const group of dupes) {
    totalAssets += group.assets?.length || 0;
  }
  console.log(`Total assets in duplicate groups: ${totalAssets}`);

  // Save snapshot
  const date = new Date().toISOString().slice(0, 10);
  const outPath = path.join(DATA, `meta/immich-dupes-${date}.json`);
  const snapshot = {
    snapshotDate: new Date().toISOString(),
    groupCount: dupes.length,
    totalAssets,
    groups: dupes,
  };
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2));
  console.log(`Saved to ${outPath}`);

  // Human-readable summary
  console.log('\nDuplicate groups:');
  for (const group of dupes) {
    const assets = group.assets || [];
    const ids = assets.map(a => a.id);
    const names = assets.map(a => a.originalFileName || a.originalPath?.split(/[/\\]/).pop() || a.id);
    console.log(`  [${group.duplicateId || '?'}] ${names.join(' ↔ ')}`);
    console.log(`    IDs: ${ids.join(', ')}`);
  }

  console.log(`\nNext step: resolve duplicates in Immich, then run immich-update-map.js ${outPath}`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
