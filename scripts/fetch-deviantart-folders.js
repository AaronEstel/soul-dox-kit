#!/usr/bin/env node
// Fetch DeviantArt gallery folder and collection folder membership.
// Saves a map of deviationid → [folder names] for gallery and favorites.
// Output: _raw/deviantart/api/folders-cache.json
//
// Run after fetch-deviantart.js, before build-deviantart-metadata.js.
// Usage: node scripts/fetch-deviantart-folders.js

const https  = require('https');
const fs     = require('fs');
const path   = require('path');
const { URLSearchParams } = require('url');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');

const envPath = path.join(DATA, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) process.env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^"|"$/g, '');
  }
}

const CLIENT_ID     = process.env.DA_CLIENT_ID;
const CLIENT_SECRET = process.env.DA_CLIENT_SECRET;
const USERNAME      = config.owner.handles.deviantart;
const API_DIR       = path.join(RAW, 'deviantart/api');
const TOKEN_FILE    = path.join(API_DIR, '.token.json');
const CACHE_FILE    = path.join(API_DIR, 'folders-cache.json');

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('Missing DA_CLIENT_ID / DA_CLIENT_SECRET in .env');
  process.exit(1);
}

// ── HTTP helpers ──

function apiGet(urlStr, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'SoulDox/1.0' }
    }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try { resolve(JSON.parse(body)); }
        catch { reject(new Error(`JSON parse error (${res.statusCode}): ${body.slice(0, 200)}`)); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function apiGetWithRetry(url, tokenHolder, retries = 5) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const data = await apiGet(url, tokenHolder.value);
    if (!data.error) return data;

    const errMsg = data.error_description || data.error || '';
    if (/expired/i.test(errMsg)) {
      console.log('\n  Token expired — refreshing...');
      tokenHolder.value = await getToken();
      continue;
    }
    const isRateLimit = /limit|throttl|too many/i.test(errMsg);
    if (!isRateLimit || attempt === retries) throw new Error(`API error: ${errMsg}`);

    const wait = Math.min(60000, 5000 * 2 ** attempt);
    console.log(`\n  Rate limited — waiting ${wait / 1000}s...`);
    await new Promise(r => setTimeout(r, wait));
  }
}

// ── Token ──

async function getToken() {
  if (!fs.existsSync(TOKEN_FILE)) {
    console.error('No cached token. Run fetch-deviantart.js first.');
    process.exit(1);
  }
  const cached = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
  if (cached.expires_at > Date.now() + 60_000) return cached.access_token;

  if (!cached.refresh_token) { console.error('Token expired, no refresh token.'); process.exit(1); }
  console.log('Refreshing token...');
  const body = new URLSearchParams({
    grant_type: 'refresh_token', client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
    refresh_token: cached.refresh_token,
  }).toString();

  const result = await new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'www.deviantart.com', path: '/oauth2/token', method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'SoulDox/1.0' }
    }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); });
    req.on('error', reject); req.write(body); req.end();
  });
  if (!result.access_token) throw new Error('Refresh failed: ' + JSON.stringify(result));
  result.expires_at = Date.now() + result.expires_in * 1000;
  result._scope = cached._scope;
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(result));
  return result.access_token;
}

// ── Paginated fetch ──

async function fetchAllInFolder(endpoint, tokenHolder, extraParams = {}) {
  const ids = [];
  let offset = 0;
  while (true) {
    const qs = new URLSearchParams({ username: USERNAME, limit: 24, offset, mature_content: 'true', ...extraParams });
    const url = `https://www.deviantart.com/api/v1/oauth2/${endpoint}?${qs}`;
    const data = await apiGetWithRetry(url, tokenHolder);
    const batch = data.results || [];
    ids.push(...batch.map(d => d.deviationid).filter(Boolean));
    if (!data.has_more || batch.length === 0) break;
    offset = data.next_offset ?? offset + 24;
    await new Promise(r => setTimeout(r, 500));
  }
  return ids;
}

async function fetchFolders(endpoint, tokenHolder) {
  const folders = [];
  let offset = 0;
  while (true) {
    const qs = new URLSearchParams({ username: USERNAME, limit: 50, offset, mature_content: 'true' });
    const url = `https://www.deviantart.com/api/v1/oauth2/${endpoint}?${qs}`;
    const data = await apiGetWithRetry(url, tokenHolder);
    const batch = data.results || [];
    folders.push(...batch);
    if (!data.has_more || batch.length === 0) break;
    offset = data.next_offset ?? offset + 50;
    await new Promise(r => setTimeout(r, 300));
  }
  return folders;
}

// Build a map of folderid → full slash-separated path by walking parent chain
function buildFolderPaths(folders) {
  const byId = new Map(folders.map(f => [f.folderid, f]));
  const pathCache = new Map();

  function getPath(folderid) {
    if (pathCache.has(folderid)) return pathCache.get(folderid);
    const folder = byId.get(folderid);
    if (!folder || !folder.name || folder.name === 'Featured') return null;
    const parentPath = folder.parentid ? getPath(folder.parentid) : null;
    const fullPath = parentPath ? `${parentPath}/${folder.name}` : folder.name;
    pathCache.set(folderid, fullPath);
    return fullPath;
  }

  for (const folder of folders) getPath(folder.folderid);
  return pathCache;
}

// ── Main ──

async function main() {
  const tokenHolder = { value: await getToken() };

  const cache = {
    gallery: {},   // deviationid → [full folder paths]
    favorites: {}, // deviationid → [full folder paths]
  };

  // ── Gallery folders ──
  console.log('Fetching gallery folders...');
  const galleryFolders = await fetchFolders('gallery/folders', tokenHolder);
  const galleryPaths = buildFolderPaths(galleryFolders);
  const realGalleryFolders = galleryFolders.filter(f => f.name && f.name !== 'Featured');
  console.log(`  ${galleryFolders.length} folders total, ${realGalleryFolders.length} named folders`);

  for (const folder of realGalleryFolders) {
    const fullPath = galleryPaths.get(folder.folderid) || folder.name;
    process.stdout.write(`  Fetching gallery/${fullPath}...`);
    const ids = await fetchAllInFolder(`gallery/${folder.folderid}`, tokenHolder);
    for (const id of ids) {
      if (!cache.gallery[id]) cache.gallery[id] = [];
      cache.gallery[id].push(fullPath);
    }
    console.log(` ${ids.length} deviations`);
    await new Promise(r => setTimeout(r, 500));
  }

  // ── Collection (favorites) folders ──
  console.log('\nFetching collection folders...');
  const collectionFolders = await fetchFolders('collections/folders', tokenHolder);
  const collectionPaths = buildFolderPaths(collectionFolders);
  const realCollectionFolders = collectionFolders.filter(f => f.name && f.name !== 'Featured');
  console.log(`  ${collectionFolders.length} folders total, ${realCollectionFolders.length} named folders`);

  for (const folder of realCollectionFolders) {
    const fullPath = collectionPaths.get(folder.folderid) || folder.name;
    process.stdout.write(`  Fetching collections/${fullPath}...`);
    const ids = await fetchAllInFolder(`collections/${folder.folderid}`, tokenHolder);
    for (const id of ids) {
      if (!cache.favorites[id]) cache.favorites[id] = [];
      cache.favorites[id].push(fullPath);
    }
    console.log(` ${ids.length} items`);
    await new Promise(r => setTimeout(r, 500));
  }

  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
  const galleryMapped = Object.keys(cache.gallery).length;
  const favMapped = Object.keys(cache.favorites).length;
  console.log(`\nDone. ${galleryMapped} gallery deviations mapped to folders, ${favMapped} favorites mapped.`);
  console.log('Next: node scripts/build-deviantart-metadata.js');
}

main().catch(e => { console.error('\nError:', e.message); process.exit(1); });
