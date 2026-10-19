#!/usr/bin/env node
// One-time cleanup: remove pfp assets from per-channel Discord albums.
// After build-discord-metadata.js moved pfps to discord/pfps, this script
// removes them from whichever channel albums they were previously added to.
//
// Usage:
//   node scripts/discord-fix-pfp-albums.js            # dry run
//   node scripts/discord-fix-pfp-albums.js --apply

const fs   = require('fs');
const path = require('path');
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
const ROOT       = DATA;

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

  // 1. Find all pfp asset IDs from the metadata + map files
  const metaPath = path.join(ROOT, 'meta/upload-metadata-discord.json');
  const mapPath  = path.join(ROOT, 'meta/immich-map.json');
  if (!fs.existsSync(metaPath) || !fs.existsSync(mapPath)) {
    console.error('Run build-discord-metadata.js and immich-apply-metadata.js first.');
    process.exit(1);
  }

  const metadata  = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const immichMap = JSON.parse(fs.readFileSync(mapPath, 'utf8')).assets || {};

  // Collect all asset IDs that belong in non-channel albums (pfps, site icons)
  const nonChannelAssetIds = new Set();
  const NON_CHANNEL_ALBUMS = new Set(['discord/pfps', 'discord/assets/site-icons']);
  for (const [relPath, meta] of Object.entries(metadata)) {
    if (NON_CHANNEL_ALBUMS.has(meta.albums?.[0])) {
      const id = immichMap[relPath];
      if (id) nonChannelAssetIds.add(id);
    }
  }
  console.log(`Found ${nonChannelAssetIds.size} non-channel asset IDs (pfps + site icons) in map.\n`);
  // Keep old variable name for the rest of the script
  const pfpAssetIds = nonChannelAssetIds;

  if (pfpAssetIds.size === 0) {
    console.log('No pfp assets found — nothing to do.');
    return;
  }

  // 2. Get all albums, find discord/* ones that aren't discord/pfps
  const { body: albumsBody } = await apiRequest('/api/albums');
  const allAlbums = JSON.parse(albumsBody);
  const discordAlbums = allAlbums.filter(a =>
    a.albumName.startsWith('discord/') && a.albumName !== 'discord/pfps'
  );
  console.log(`Checking ${discordAlbums.length} discord channel albums for pfp assets...`);

  let totalRemoved = 0;

  for (const album of discordAlbums) {
    // 3. Get full asset list for this album
    const { body: detailBody } = await apiRequest(`/api/albums/${album.id}`);
    const detail = JSON.parse(detailBody);
    const assetIds = (detail.assets || []).map(a => a.id);

    const toRemove = assetIds.filter(id => pfpAssetIds.has(id));
    if (toRemove.length === 0) continue;

    console.log(`  "${album.albumName}": removing ${toRemove.length} pfps`);

    if (APPLY) {
      const { status } = await apiRequest(`/api/albums/${album.id}/assets`, 'DELETE', { ids: toRemove });
      if (status !== 200 && status !== 204) {
        console.error(`    Warning: DELETE returned ${status}`);
      }
    }

    totalRemoved += toRemove.length;
  }

  console.log(`\n${APPLY ? 'Removed' : 'Would remove'} ${totalRemoved} non-channel asset memberships across ${discordAlbums.length} albums.`);
  if (!APPLY) console.log('Run with --apply to execute.');
}

main().catch(e => { console.error('\nError:', e.message); process.exit(1); });
