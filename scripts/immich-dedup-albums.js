#!/usr/bin/env node
// Find and merge duplicate Immich albums (same name, multiple IDs).
// Keeps the album with the most assets; moves all other assets into it; deletes the rest.
//
// Usage:
//   node scripts/immich-dedup-albums.js            # dry run (default)
//   node scripts/immich-dedup-albums.js --apply    # actually merge + delete
//
// Config via .env: IMMICH_URL, IMMICH_API_KEY

const fs   = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { DATA } = require('./lib/paths');

const envFile = path.join(DATA, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m) process.env[m[1]] = m[2].trim();
  }
}

const IMMICH_URL = (process.env.IMMICH_URL || '').replace(/\/$/, '');
const API_KEY    = process.env.IMMICH_API_KEY || '';
const APPLY      = process.argv.includes('--apply');

if (!IMMICH_URL || !API_KEY) {
  console.error('Missing IMMICH_URL or IMMICH_API_KEY in .env');
  process.exit(1);
}

// ── HTTP helpers ──

function apiRequest(endpoint, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const lib = IMMICH_URL.startsWith('https') ? https : http;
    const bodyStr = body ? JSON.stringify(body) : null;
    const headers = { 'x-api-key': API_KEY, Accept: 'application/json' };
    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const req = lib.request(`${IMMICH_URL}${endpoint}`, { method, headers }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function getAllAlbums() {
  const { body, status } = await apiRequest('/api/albums');
  if (status !== 200) throw new Error(`GET /api/albums → ${status}: ${body.slice(0, 200)}`);
  return JSON.parse(body);
}

// Immich v3 dropped `assets` from the album response, so album contents come from POST /api/search/metadata
// (works on v2 too). An album that reports assets but returns none stops the run, so a lookup failure can never
// make an album look empty and get deleted.
async function getAlbumAssets(albumId, expectedCount = 0) {
  const ids = [];
  for (let page = 1; page; ) {
    const { body, status } = await apiRequest('/api/search/metadata', 'POST', { albumIds: [albumId], page, size: 1000 });
    if (status !== 200) throw new Error(`POST /api/search/metadata (album ${albumId}) → ${status}: ${body.slice(0, 200)}`);
    const { assets } = JSON.parse(body);
    for (const a of assets.items || []) ids.push(a.id);
    page = assets.nextPage ? Number(assets.nextPage) : 0;
  }
  if (expectedCount > 0 && ids.length === 0) throw new Error(`album ${albumId} reports ${expectedCount} assets but the search returned none; stopping`);
  return ids;
}

async function addAssets(albumId, assetIds) {
  if (assetIds.length === 0) return;
  const CHUNK = 2000;
  for (let i = 0; i < assetIds.length; i += CHUNK) {
    const slice = assetIds.slice(i, i + CHUNK);
    const { status } = await apiRequest(`/api/albums/${albumId}/assets`, 'PUT', { ids: slice });
    if (status !== 200 && status !== 201) {
      throw new Error(`PUT /api/albums/${albumId}/assets → ${status}`);
    }
  }
}

async function deleteAlbum(albumId) {
  const { status } = await apiRequest(`/api/albums/${albumId}`, 'DELETE');
  if (status !== 200 && status !== 204) {
    throw new Error(`DELETE /api/albums/${albumId} → ${status}`);
  }
}

// ── Main ──

async function main() {
  console.log(APPLY ? '[APPLY MODE] Changes will be made.\n' : '[DRY RUN] No changes will be made. Pass --apply to execute.\n');

  const albums = await getAllAlbums();
  console.log(`Fetched ${albums.length} albums from Immich.`);

  // Group by albumName
  const byName = new Map();
  for (const a of albums) {
    if (!byName.has(a.albumName)) byName.set(a.albumName, []);
    byName.get(a.albumName).push(a);
  }

  const dupeGroups = [...byName.entries()].filter(([, list]) => list.length > 1);
  console.log(`Found ${dupeGroups.length} album names with duplicates.\n`);

  if (dupeGroups.length === 0) {
    console.log('No duplicates. Nothing to do.');
    return;
  }

  const report = [];

  for (const [name, list] of dupeGroups) {
    // Winner = most assets; ties broken by oldest albumId (stable sort)
    list.sort((a, b) => (b.assetCount ?? 0) - (a.assetCount ?? 0));
    const winner = list[0];
    const losers  = list.slice(1);

    const loserCounts = losers.map(l => `${l.id.slice(0, 8)}… (${l.assetCount ?? '?'} assets)`).join(', ');
    console.log(`"${name}":`);
    console.log(`  keep   ${winner.id.slice(0, 8)}… (${winner.assetCount ?? '?'} assets)`);
    console.log(`  merge  ${loserCounts}`);

    if (APPLY) {
      // Fetch full asset lists for losers
      let moved = 0;
      for (const loser of losers) {
        const assetIds = await getAlbumAssets(loser.id, loser.assetCount ?? 0);
        await addAssets(winner.id, assetIds);
        moved += assetIds.length;
        await deleteAlbum(loser.id);
        console.log(`    merged ${assetIds.length} assets, deleted ${loser.id.slice(0, 8)}…`);
      }
      report.push({ name, keepId: winner.id, deleted: losers.map(l => l.id), moved });
    } else {
      report.push({ name, keepId: winner.id, wouldDelete: losers.map(l => l.id) });
    }
    console.log();
  }

  const reportPath = path.join(DATA, 'meta/immich-dedup-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`Report written to meta/immich-dedup-report.json`);

  if (!APPLY) {
    console.log(`\nRun with --apply to execute the merges.`);
  } else {
    const totalMoved = report.reduce((s, r) => s + (r.moved || 0), 0);
    const totalDeleted = report.reduce((s, r) => s + (r.deleted?.length || 0), 0);
    console.log(`Done. ${totalMoved} assets re-homed, ${totalDeleted} duplicate albums deleted.`);
  }
}

main().catch(e => { console.error('\nError:', e.message); process.exit(1); });
