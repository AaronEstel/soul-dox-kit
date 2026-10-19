#!/usr/bin/env node
// Apply metadata (tags, albums, descriptions) to already-uploaded Immich assets.
// Looks up asset IDs in meta/immich-map.json, then applies via Immich API.
// Idempotent — safe to re-run; tags/album memberships will not be duplicated.
//
// Strategy: batch by tag/album (one bulk PUT per unique tag/album) rather than
// per-file, reducing request count from O(files × tags) to O(unique_tags + unique_albums).
// Descriptions are still per-asset but run concurrently.
//
// Usage:
//   node scripts/immich-apply-metadata.js --metadata=<file>
//
// Options:
//   --dry-run              Preview without applying
//   --concurrency=N        Parallel description updates (default 16)
//   --chunk=N              Max asset IDs per bulk tag/album request (default 2000)
//   --metadata=<file>      Required: JSON file with per-file tags/albums/description/timestamp
//
// Config via .env: IMMICH_URL, IMMICH_API_KEY

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { DATA } = require('./lib/paths');

const envFile = path.join(DATA, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m) process.env[m[1]] = m[2].trim();
  }
}

const IMMICH_URL = (process.env.IMMICH_URL || '').replace(/\/$/, '');
const API_KEY = process.env.IMMICH_API_KEY || '';
const ROOT = DATA;
const MAP_PATH = path.join(ROOT, 'meta/immich-map.json');

const flags = process.argv.slice(2).filter(a => a.startsWith('--'));
const DRY_RUN = flags.includes('--dry-run');
const concurrencyFlag = flags.find(f => f.startsWith('--concurrency='));
const CONCURRENCY = concurrencyFlag ? parseInt(concurrencyFlag.split('=')[1]) : 16;
const chunkFlag = flags.find(f => f.startsWith('--chunk='));
const CHUNK = chunkFlag ? parseInt(chunkFlag.split('=')[1]) : 2000;
const metadataFlag = flags.find(f => f.startsWith('--metadata='));
const METADATA_FILE = metadataFlag ? metadataFlag.split('=').slice(1).join('=') : null;

if (!METADATA_FILE) {
  console.error('Usage: node immich-apply-metadata.js --metadata=<file> [--dry-run] [--concurrency=N] [--chunk=N]');
  process.exit(1);
}
if (!IMMICH_URL || !API_KEY) {
  console.error('Missing IMMICH_URL or IMMICH_API_KEY.');
  process.exit(1);
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

function apiRequest(endpoint, method, body) {
  return new Promise((resolve, reject) => {
    const lib = IMMICH_URL.startsWith('https') ? https : http;
    const bodyStr = body ? JSON.stringify(body) : null;
    const headers = { 'x-api-key': API_KEY, 'Accept': 'application/json' };
    if (bodyStr) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(bodyStr); }
    const req = lib.request(`${IMMICH_URL}${endpoint}`, { method: method || 'GET', headers }, res => {
      let data = ''; res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function loadTags() {
  const { body } = await apiRequest('/api/tags');
  // Key by full path (`value`), not `name` — for nested tags like
  // "deviantart/aiart", Immich's `name` is only the last segment.
  return new Map(JSON.parse(body).map(t => [t.value, t.id]));
}

async function ensureTag(name, tagMap) {
  if (tagMap.has(name)) return tagMap.get(name);
  // Upsert creates any missing parents for "a/b" paths
  const { body } = await apiRequest('/api/tags', 'PUT', { tags: [name] });
  const tag = JSON.parse(body).find(t => t.value === name);
  if (!tag) throw new Error(`tag upsert failed for "${name}": ${body.slice(0, 200)}`);
  tagMap.set(name, tag.id);
  return tag.id;
}

async function loadAlbums() {
  const { body } = await apiRequest('/api/albums');
  const albums = JSON.parse(body);
  // If Immich has duplicate album names, keep the one with the most assets
  // to avoid creating yet another duplicate on re-run.
  const map = new Map();
  for (const a of albums) {
    const existing = map.get(a.albumName);
    if (!existing || (a.assetCount ?? 0) > (existing._assetCount ?? 0)) {
      map.set(a.albumName, { id: a.id, _assetCount: a.assetCount ?? 0 });
    }
  }
  return new Map([...map.entries()].map(([name, v]) => [name, v.id]));
}

async function ensureAlbum(name, albumMap) {
  if (albumMap.has(name)) return albumMap.get(name);
  const { body } = await apiRequest('/api/albums', 'POST', { albumName: name, assetIds: [] });
  const album = JSON.parse(body);
  albumMap.set(name, album.id);
  return album.id;
}

// Run tasks with bounded concurrency
async function pool(tasks, limit) {
  const results = [];
  let i = 0;
  async function worker() {
    while (i < tasks.length) {
      const idx = i++;
      results[idx] = await tasks[idx]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  if (DRY_RUN) console.log('[DRY RUN] No changes will be made.\n');

  const mpath = path.resolve(METADATA_FILE);
  if (!fs.existsSync(mpath)) { console.error(`Metadata file not found: ${mpath}`); process.exit(1); }
  const fileMetadata = JSON.parse(fs.readFileSync(mpath, 'utf8'));
  console.log(`Loaded metadata for ${Object.keys(fileMetadata).length} files`);

  const immichMap = fs.existsSync(MAP_PATH)
    ? JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'))
    : { assets: {} };
  if (!immichMap.assets) immichMap.assets = {};

  // Build reverse indices: tag/album → [assetId], assetId → per-asset fields
  const tagAssets = new Map();    // tagName   → Set<assetId>
  const albumAssets = new Map();  // albumName → Set<assetId>
  const assetUpdates = new Map(); // assetId   → { description?, latitude?, longitude? }
  let notInMap = 0;

  for (const [relPath, meta] of Object.entries(fileMetadata)) {
    const assetId = immichMap.assets[relPath];
    if (!assetId) { notInMap++; continue; }

    for (const tag of (meta.tags || [])) {
      if (!tagAssets.has(tag)) tagAssets.set(tag, new Set());
      tagAssets.get(tag).add(assetId);
    }
    for (const album of (meta.albums || [])) {
      if (!albumAssets.has(album)) albumAssets.set(album, new Set());
      albumAssets.get(album).add(assetId);
    }
    const update = {};
    if (meta.description) update.description = meta.description;
    if (meta.latitude != null) update.latitude = meta.latitude;
    if (meta.longitude != null) update.longitude = meta.longitude;
    if (meta.timestamp) update.dateTimeOriginal = meta.timestamp;
    if (Object.keys(update).length > 0) assetUpdates.set(assetId, update);
  }

  const inMap = Object.keys(fileMetadata).length - notInMap;
  console.log(`In map: ${inMap} assets matched, not yet uploaded: ${notInMap}`);
  console.log(`Unique tags: ${tagAssets.size}, unique albums: ${albumAssets.size}, assets with updates: ${assetUpdates.size}`);

  if (tagAssets.size + albumAssets.size + assetUpdates.size === 0) {
    console.log('Nothing to do.');
    return;
  }

  if (DRY_RUN) {
    console.log('\nTags:');
    for (const [tag, ids] of tagAssets) console.log(`  ${tag}: ${ids.size} assets`);
    console.log('\nAlbums (first 10):');
    for (const [album, ids] of [...albumAssets.entries()].slice(0, 10))
      console.log(`  ${album}: ${ids.size} assets`);
    if (albumAssets.size > 10) console.log(`  ...and ${albumAssets.size - 10} more albums`);
    return;
  }

  console.log('\nLoading existing tags and albums…');
  const [tagMap, albumMap] = await Promise.all([loadTags(), loadAlbums()]);
  console.log(`  ${tagMap.size} tags, ${albumMap.size} albums loaded`);

  const startTime = Date.now();
  let reqDone = 0;
  const totalReqs = tagAssets.size + albumAssets.size + assetUpdates.size;
  const failures = [];

  function progress() {
    const elapsed = (Date.now() - startTime) / 1000;
    const rate = elapsed > 0 ? reqDone / elapsed : 0;
    const eta = rate > 0 ? Math.round((totalReqs - reqDone) / rate) : '?';
    process.stdout.write(`\r  ${reqDone}/${totalReqs} ops — ${Math.round(rate * 10) / 10}/s ETA ${eta}s    `);
  }

  // ── Tags (one bulk PUT per unique tag, chunked) ───────────────────────────
  console.log(`\n\nApplying ${tagAssets.size} tags…`);
  for (const [tagName, assetIdSet] of tagAssets) {
    let tagId;
    try { tagId = await ensureTag(tagName, tagMap); }
    catch (e) { failures.push({ op: `tag:${tagName}`, error: e.message }); reqDone++; continue; }
    const ids = [...assetIdSet];
    for (let i = 0; i < ids.length; i += CHUNK) {
      try {
        await apiRequest(`/api/tags/${tagId}/assets`, 'PUT', { ids: ids.slice(i, i + CHUNK) });
      } catch (e) {
        failures.push({ op: `tag:${tagName}`, error: e.message });
      }
    }
    reqDone++;
    progress();
  }

  // ── Albums (one bulk PUT per unique album, chunked) ───────────────────────
  console.log(`\n\nApplying ${albumAssets.size} albums…`);
  // Create new albums sequentially to avoid races, then bulk-add assets in parallel
  const albumIds = new Map();
  for (const albumName of albumAssets.keys()) {
    albumIds.set(albumName, await ensureAlbum(albumName, albumMap));
  }

  const albumTasks = [...albumAssets.entries()].map(([albumName, assetIdSet]) => async () => {
    const albumId = albumIds.get(albumName);
    const ids = [...assetIdSet];
    for (let i = 0; i < ids.length; i += CHUNK) {
      try {
        await apiRequest(`/api/albums/${albumId}/assets`, 'PUT', { ids: ids.slice(i, i + CHUNK) });
      } catch (e) {
        failures.push({ op: `album:${albumName}`, error: e.message });
      }
    }
    reqDone++;
    progress();
  });

  await pool(albumTasks, CONCURRENCY);

  // ── Per-asset updates (description, GPS) ────────────────────────────────
  if (assetUpdates.size > 0) {
    console.log(`\n\nApplying ${assetUpdates.size} per-asset updates (description/GPS)…`);
    const updateTasks = [...assetUpdates.entries()].map(([assetId, fields]) => async () => {
      try {
        await apiRequest(`/api/assets/${assetId}`, 'PUT', fields);
      } catch (e) {
        failures.push({ op: `update:${assetId}`, error: e.message });
      }
      reqDone++;
      progress();
    });
    await pool(updateTasks, CONCURRENCY);
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n\nDone in ${elapsed}s. ${reqDone} ops, ${failures.length} failed.`);
  if (failures.length > 0) {
    console.log(`\nFirst ${Math.min(failures.length, 20)} failures:`);
    for (const f of failures.slice(0, 20))
      console.log(`  ${f.op}: ${f.error}`);
    if (failures.length > 20) console.log(`  ...and ${failures.length - 20} more`);
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
