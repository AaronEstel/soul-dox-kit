#!/usr/bin/env node
// Create Immich albums mirroring folder structure.
// Each unique folder gets an album named by its path with the /mnt prefix stripped.
// Existing albums are reused; new assets are appended (duplicates ignored by Immich).
//
// Usage:
//   node scripts/immich-folder-albums.js            # create/update albums
//   node scripts/immich-folder-albums.js --dry-run  # preview only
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
const DRY_RUN = process.argv.includes('--dry-run');

if (!IMMICH_URL || !API_KEY) {
  console.error('Missing IMMICH_URL or IMMICH_API_KEY.');
  process.exit(1);
}

function request(url, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const lib = parsed.protocol === 'https:' ? https : http;
    const bodyStr = body ? JSON.stringify(body) : null;
    const headers = { 'x-api-key': API_KEY, 'Accept': 'application/json' };
    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const r = lib.request(url, { method, headers }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    r.on('error', reject);
    if (bodyStr) r.write(bodyStr);
    r.end();
  });
}

async function apiGet(endpoint) {
  const { status, body } = await request(`${IMMICH_URL}${endpoint}`);
  if (status >= 400) throw new Error(`GET ${endpoint}: HTTP ${status}`);
  return JSON.parse(body);
}

async function apiPost(endpoint, data) {
  const { status, body } = await request(`${IMMICH_URL}${endpoint}`, 'POST', data);
  if (status >= 400) throw new Error(`POST ${endpoint}: HTTP ${status} — ${body.slice(0, 200)}`);
  return JSON.parse(body);
}

async function apiPut(endpoint, data) {
  const { status, body } = await request(`${IMMICH_URL}${endpoint}`, 'PUT', data);
  if (status >= 400) throw new Error(`PUT ${endpoint}: HTTP ${status} — ${body.slice(0, 200)}`);
  return JSON.parse(body);
}

async function fetchAllAssets() {
  const assets = [];
  let page = 1;
  const size = 1000;
  while (true) {
    process.stdout.write(`\r  Fetching page ${page}… (${assets.length} assets so far)`);
    const data = await apiPost('/api/search/metadata', { size, page });
    const items = data?.assets?.items || [];
    assets.push(...items);
    if (items.length < size) break;
    page++;
  }
  process.stdout.write(`\r  Fetched ${assets.length} assets total                          \n`);
  return assets;
}

function groupByFolder(assets) {
  const groups = new Map();
  for (const asset of assets) {
    const originalPath = asset.originalPath || '';
    if (!originalPath) continue;
    const dir = path.posix.dirname(originalPath);
    const stripped = dir.replace(/^\/mnt\/?/, '').replace(/\/$/, '');
    if (!stripped) continue;
    // Add asset to every ancestor album (leaf → root)
    const parts = stripped.split('/');
    for (let i = 0; i < parts.length; i++) {
      const albumName = parts.slice(0, i + 1).join('/');
      if (!groups.has(albumName)) groups.set(albumName, new Set());
      groups.get(albumName).add(asset.id);
    }
  }
  // Convert Sets to Arrays (Sets deduplicate in case of re-runs)
  return new Map([...groups.entries()].map(([k, v]) => [k, [...v]]));
}

async function main() {
  if (DRY_RUN) console.log('[DRY RUN] No changes will be made.\n');

  console.log('Fetching all assets…');
  const assets = await fetchAllAssets();

  const groups = groupByFolder(assets);
  console.log(`Found ${groups.size} unique folders\n`);

  console.log('Loading existing albums…');
  const existingAlbums = await apiGet('/api/albums');
  const albumsByName = new Map(existingAlbums.map(a => [a.albumName, a.id]));
  console.log(`  ${existingAlbums.length} existing albums\n`);

  let created = 0, updated = 0;
  const sorted = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));

  for (const [albumName, assetIds] of sorted) {
    const existingId = albumsByName.get(albumName);
    if (!existingId) {
      if (DRY_RUN) {
        console.log(`  [create] "${albumName}" — ${assetIds.length} assets`);
      } else {
        const album = await apiPost('/api/albums', { albumName, assetIds });
        albumsByName.set(albumName, album.id);
        console.log(`  Created: "${albumName}" — ${assetIds.length} assets`);
      }
      created++;
    } else {
      if (DRY_RUN) {
        console.log(`  [update] "${albumName}" — ${assetIds.length} assets`);
      } else {
        await apiPut(`/api/albums/${existingId}/assets`, { ids: assetIds });
        console.log(`  Updated: "${albumName}" — ${assetIds.length} assets`);
      }
      updated++;
    }
  }

  console.log(`\nDone. ${created} created, ${updated} updated.`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
