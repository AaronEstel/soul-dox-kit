#!/usr/bin/env node
// One-time cleanup: remove deviations from old flat DA folder albums now that
// hierarchical albums (e.g. deviantart/favorites/parent/child) exist.
// Deletes the flat album entirely if all its assets are covered by deeper albums.
//
// Usage:
//   node scripts/deviantart-fix-folder-albums.js            # dry run
//   node scripts/deviantart-fix-folder-albums.js --apply

const fs    = require('fs');
const path  = require('path');
const http  = require('http');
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

if (!IMMICH_URL || !API_KEY) { console.error('Missing IMMICH_URL or IMMICH_API_KEY'); process.exit(1); }

function apiRequest(endpoint, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const lib = IMMICH_URL.startsWith('https') ? https : http;
    const bodyStr = body ? JSON.stringify(body) : null;
    const headers = { 'x-api-key': API_KEY, Accept: 'application/json' };
    if (bodyStr) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(bodyStr); }
    const req = lib.request(`${IMMICH_URL}${endpoint}`, { method, headers }, res => {
      let data = ''; res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function main() {
  console.log(APPLY ? '[APPLY] Changes will be made.\n' : '[DRY RUN] Pass --apply to execute.\n');

  const { body } = await apiRequest('/api/albums');
  const allAlbums = JSON.parse(body);

  // Collect all DA folder albums (deviantart/gallery/* and deviantart/favorites/*)
  // but NOT the base deviantart/gallery and deviantart/favorites albums
  const DA_PREFIXES = ['deviantart/gallery/', 'deviantart/favorites/'];
  const daAlbums = allAlbums.filter(a => DA_PREFIXES.some(p => a.albumName.startsWith(p)));

  // Split into flat (no slash after the prefix) vs deep (has slash after prefix)
  const flatAlbums = daAlbums.filter(a => {
    const suffix = DA_PREFIXES.find(p => a.albumName.startsWith(p));
    return !a.albumName.slice(suffix.length).includes('/');
  });
  const deepAlbumNames = new Set(
    daAlbums
      .filter(a => {
        const suffix = DA_PREFIXES.find(p => a.albumName.startsWith(p));
        return a.albumName.slice(suffix.length).includes('/');
      })
      .map(a => a.albumName)
  );

  console.log(`DA folder albums: ${daAlbums.length} total, ${flatAlbums.length} flat, ${deepAlbumNames.size} hierarchical`);

  if (flatAlbums.length === 0) {
    console.log('No flat albums found — nothing to do.');
    return;
  }

  // For each flat album, check if a deeper version exists (any deep album ending in /flatname)
  const toDelete = [];
  const toKeep = [];

  for (const album of flatAlbums) {
    const prefix = DA_PREFIXES.find(p => album.albumName.startsWith(p));
    const leafName = album.albumName.slice(prefix.length);
    const hasDeeper = [...deepAlbumNames].some(name =>
      name.startsWith(prefix) && name.endsWith('/' + leafName)
    );

    if (hasDeeper) {
      toDelete.push(album);
    } else {
      toKeep.push(album);
    }
  }

  console.log(`\nFlat albums with a deeper equivalent (will delete): ${toDelete.length}`);
  for (const a of toDelete) console.log(`  DELETE "${a.albumName}" (${a.assetCount ?? '?'} assets)`);

  console.log(`\nFlat albums with NO deeper equivalent (will keep): ${toKeep.length}`);
  for (const a of toKeep) console.log(`  KEEP   "${a.albumName}" (${a.assetCount ?? '?'} assets)`);

  if (!APPLY || toDelete.length === 0) {
    if (!APPLY) console.log('\nRun with --apply to delete the redundant flat albums.');
    return;
  }

  let deleted = 0;
  for (const album of toDelete) {
    const { status } = await apiRequest(`/api/albums/${album.id}`, 'DELETE');
    if (status === 200 || status === 204) {
      console.log(`  Deleted "${album.albumName}"`);
      deleted++;
    } else {
      console.error(`  Failed to delete "${album.albumName}" (${status})`);
    }
  }

  console.log(`\nDone. ${deleted} flat albums deleted.`);
}

main().catch(e => { console.error('\nError:', e.message); process.exit(1); });
