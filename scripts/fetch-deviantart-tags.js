#!/usr/bin/env node
// Fetch per-deviation tags from DeviantArt API.
// Reads deviation IDs from gallery.json + favorites.json, fetches in batches of 50
// via /deviation/metadata.
// Saves to _raw/deviantart/api/tags-cache.json — resumable, skips already-fetched IDs.
//
// Run after fetch-deviantart.js, before build-deviantart-metadata.js.
// Usage: node scripts/fetch-deviantart-tags.js

const https  = require('https');
const fs     = require('fs');
const path   = require('path');
const { DATA, RAW } = require('./lib/paths');

const envPath = path.join(DATA, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) process.env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^"|"$/g, '');
  }
}

const CLIENT_ID     = process.env.DA_CLIENT_ID;
const CLIENT_SECRET = process.env.DA_CLIENT_SECRET;
const API_DIR       = path.join(RAW, 'deviantart/api');
const TOKEN_FILE    = path.join(API_DIR, '.token.json');
const CACHE_FILE    = path.join(API_DIR, 'tags-cache.json');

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
      headers: {
        Authorization: `Bearer ${token}`,
        'User-Agent': 'SoulDox/1.0 (personal archive)',
      }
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
    const isExpired   = /expired/i.test(errMsg);
    const isRateLimit = /limit|throttl|too many/i.test(errMsg);

    if (isExpired) {
      console.log('\n  Token expired mid-run — refreshing...');
      tokenHolder.value = await getToken();
      continue; // retry immediately with new token
    }
    if (!isRateLimit || attempt === retries) {
      throw new Error(`API error: ${errMsg || JSON.stringify(data)}`);
    }

    const wait = Math.min(60000, 5000 * 2 ** attempt);
    console.log(`\n  Rate limited — waiting ${wait / 1000}s...`);
    await new Promise(r => setTimeout(r, wait));
  }
}

// ── Token (reuse cached token from fetch-deviantart.js) ──

async function getToken() {
  if (!fs.existsSync(TOKEN_FILE)) {
    console.error('No cached token found. Run fetch-deviantart.js first to authorize.');
    process.exit(1);
  }
  const cached = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
  if (cached.expires_at > Date.now() + 60_000) return cached.access_token;

  if (!cached.refresh_token) {
    console.error('Token expired and no refresh token. Re-run fetch-deviantart.js.');
    process.exit(1);
  }

  console.log('Refreshing token...');
  const { URLSearchParams } = require('url');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    refresh_token: cached.refresh_token,
  }).toString();

  const result = await new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'www.deviantart.com',
      path: '/oauth2/token',
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'SoulDox/1.0' }
    }, res => {
      let data = ''; res.on('data', d => data += d);
      res.on('end', () => resolve(JSON.parse(data)));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });

  if (!result.access_token) throw new Error('Token refresh failed: ' + JSON.stringify(result));
  result.expires_at = Date.now() + result.expires_in * 1000;
  result._scope = cached._scope;
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(result));
  return result.access_token;
}

// ── Main ──

async function main() {
  const galleryFile  = path.join(API_DIR, 'gallery.json');
  const favoritesFile = path.join(API_DIR, 'favorites.json');

  if (!fs.existsSync(galleryFile)) {
    console.error('gallery.json not found — run fetch-deviantart.js first');
    process.exit(1);
  }

  // Collect all unique deviation IDs (gallery + favorites)
  const deviations = new Map(); // id → { title, source }
  for (const dev of JSON.parse(fs.readFileSync(galleryFile, 'utf8'))) {
    if (!dev.is_deleted) deviations.set(dev.deviationid, { title: dev.title, source: 'gallery' });
  }
  if (fs.existsSync(favoritesFile)) {
    for (const dev of JSON.parse(fs.readFileSync(favoritesFile, 'utf8'))) {
      if (!dev.is_deleted && !deviations.has(dev.deviationid)) {
        deviations.set(dev.deviationid, { title: dev.title, source: 'favorite' });
      }
    }
  }
  console.log(`Total deviations: ${deviations.size} (gallery + favorites)`);

  // Load existing cache
  const cache = fs.existsSync(CACHE_FILE)
    ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
    : {};

  // null = previously failed, retry; [] = genuinely no tags (skip)
  const pending = [...deviations.keys()].filter(id => !(id in cache) || cache[id] === null);
  const alreadyDone = Object.values(cache).filter(v => v !== null).length;
  console.log(`Already cached: ${alreadyDone}, pending/retry: ${pending.length}`);

  if (pending.length === 0) {
    console.log('All tags already fetched.');
    return;
  }

  const tokenHolder = { value: await getToken() };

  // Save progress and exit cleanly on Ctrl+C
  process.on('SIGINT', () => {
    console.log('\n\nInterrupted — saving cache...');
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
    console.log(`Saved ${Object.keys(cache).filter(k => cache[k] !== null).length} entries. Resume any time with: node scripts/fetch-deviantart-tags.js`);
    process.exit(0);
  });

  // Tags only come back from /deviation/metadata (not /deviation/{id}), which
  // takes up to 50 IDs per request.
  async function fetchMetadata(ids) {
    const qs = ids.map(id => `deviationids[]=${id}`).join('&') + '&mature_content=true';
    const data = await apiGetWithRetry(`https://www.deviantart.com/api/v1/oauth2/deviation/metadata?${qs}`, tokenHolder);
    for (const m of data.metadata || []) {
      cache[m.deviationid] = (m.tags || []).map(t => t.tag_name);
    }
    for (const id of ids) if (!(id in cache)) cache[id] = null; // not returned (deleted?) — retry next run
  }

  const BATCH = 50;
  let done = 0;

  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH);
    for (const id of batch) delete cache[id];
    try {
      await fetchMetadata(batch);
    } catch (e) {
      // One bad ID can fail the whole batch — fall back to one at a time
      console.error(`\n  Batch failed (${e.message}) — retrying individually...`);
      for (const id of batch) {
        try { await fetchMetadata([id]); }
        catch (e2) { console.error(`\n  Warning: failed ${id}: ${e2.message}`); cache[id] = null; }
        await new Promise(r => setTimeout(r, 1000));
      }
    }

    done += batch.length;
    process.stdout.write(`\r  ${done}/${pending.length} fetched`);
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
    await new Promise(r => setTimeout(r, 2000));
  }

  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
  console.log(`\nDone. Tags cached for ${Object.keys(cache).length} deviations → ${CACHE_FILE}`);
  console.log('Next: node scripts/build-deviantart-metadata.js');
}

main().catch(e => { console.error('\nError:', e.message); process.exit(1); });
