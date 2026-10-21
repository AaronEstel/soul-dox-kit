#!/usr/bin/env node
// After resolving duplicates in Immich, run this to update meta/immich-map.json.
// It reads the pre-resolution snapshot, checks which assets still exist via the API,
// and records kept_id → deleted_id pairs so stale references can be traced.
//
// Usage: node scripts/immich-update-map.js meta/immich-dupes-YYYY-MM-DD.json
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

const snapshotFile = process.argv[2];
if (!snapshotFile) {
  console.error('Usage: node immich-update-map.js <snapshot-file>');
  console.error('Example: node immich-update-map.js meta/immich-dupes-2026-05-26.json');
  process.exit(1);
}
if (!IMMICH_URL || !API_KEY) {
  console.error('Missing IMMICH_URL or IMMICH_API_KEY.');
  process.exit(1);
}

function request(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method,
      headers: { 'x-api-key': API_KEY, 'Accept': 'application/json' }
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.end();
  });
}

// Every asset id that is live (not trashed), read once from the search API: one request per 1,000 assets instead of
// one per group member, and no group gets misread as resolved because a single lookup failed.
async function liveAssetIds() {
  const live = new Set();
  for (let page = 1; page; ) {
    const r = await fetch(`${IMMICH_URL}/api/search/metadata`, { method: 'POST', headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ page, size: 1000 }) });
    if (!r.ok) throw new Error(`POST /api/search/metadata → ${r.status}`);
    const { assets } = await r.json();
    for (const a of assets.items) if (!a.isTrashed) live.add(a.id);
    page = assets.nextPage ? Number(assets.nextPage) : 0;
    process.stderr.write(`\r  ${live.size} live assets`);
  }
  process.stderr.write('\n');
  return live;
}

async function main() {
  const snapshot = JSON.parse(fs.readFileSync(path.resolve(snapshotFile), 'utf8'));
  console.log(`Snapshot from ${snapshot.snapshotDate}, ${snapshot.groupCount} groups`);

  // Load or init the map
  const mapPath = path.join(DATA, 'meta/immich-map.json');
  const immichMap = fs.existsSync(mapPath)
    ? JSON.parse(fs.readFileSync(mapPath, 'utf8'))
    : { note: 'Maps raw source file paths to Immich asset IDs. Also tracks deleted duplicate IDs → kept IDs.', assets: {}, deletedDuplicates: {} };

  if (!immichMap.assets) immichMap.assets = {};
  if (!immichMap.deletedDuplicates) immichMap.deletedDuplicates = {};

  let resolved = 0, skipped = 0, repointed = 0;
  const live = await liveAssetIds();
  if (live.size === 0) throw new Error('no live assets returned; not touching the map');
  // source file -> asset id, reversed, so a removed copy's map entries can be pointed at the copy that was kept
  const relsOf = new Map();
  for (const [rel, id] of Object.entries(immichMap.assets)) (relsOf.get(id) || relsOf.set(id, []).get(id)).push(rel);

  for (const group of snapshot.groups) {
    const assets = group.assets || [];
    if (assets.length < 2) continue;

    // Check which assets still exist
    const checks = assets.map(a => ({ ...a, active: live.has(a.id) }));

    const surviving = checks.filter(a => a.active);
    const deleted = checks.filter(a => !a.active);

    if (deleted.length === 0) {
      // No resolution yet — still pending
      skipped++;
      continue;
    }

    if (surviving.length === 0) {
      console.warn(`  Group ${group.duplicateId}: ALL assets deleted — cannot determine kept ID`);
      skipped++;
      continue;
    }

    // Record deleted → kept mappings
    const keptId = surviving[0].id;
    for (const d of deleted) {
      immichMap.deletedDuplicates[d.id] = {
        keptId,
        originalFileName: d.originalFileName || null,
        resolvedDate: new Date().toISOString().slice(0, 10),
      };
      // the source files that pointed at the removed copy now point at the kept one
      for (const rel of relsOf.get(d.id) || []) { immichMap.assets[rel] = keptId; repointed++; }
    }
    resolved++;
  }

  fs.copyFileSync(mapPath, mapPath.replace(/\.json$/, `.before-dedupe-${new Date().toISOString().slice(0, 10)}.json`));
  fs.writeFileSync(mapPath, JSON.stringify(immichMap, null, 2));
  console.log(`\nResolved ${resolved} group(s), skipped ${skipped} (unresolved or missing); ${repointed} source files now point at the kept copy`);
  console.log(`Map saved to ${mapPath}`);

  if (Object.keys(immichMap.deletedDuplicates).length > 0) {
    console.log(`\nTotal tracked deletions: ${Object.keys(immichMap.deletedDuplicates).length}`);
    console.log('Run immich-check-refs.js to find any Soul Dox entries referencing deleted IDs.');
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
