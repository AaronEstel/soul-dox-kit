#!/usr/bin/env node
// Caption images using the caption service (scripts/caption_service.py on a GPU machine; config.captionHost).
// Reads immich-map.json to find all uploaded assets, sends uncaptioned ones to
// the service, and applies caption as description + WD14 tags via Immich API.
//
// Resumable: results cached in _raw/caption-cache.json (keyed by Immich asset ID). Each caption is also written
// beside its image as "<file>.caption.txt", which is how the rest of the kit shows it.
//
// Usage:
//   node scripts/caption-images.js [--host gpu-box] [--port 5555]
//   node scripts/caption-images.js --dry-run       # count pending, no changes
//   node scripts/caption-images.js --filter discord # only paths containing "discord"

const fs   = require('fs');
const path = require('path');
const config = require('./lib/config');
const http = require('http');
const https = require('https');
const { DATA, RAW } = require('./lib/paths');

// --- Config ---
const args = process.argv.slice(2);
function argVal(flag) { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; }

const HOST    = argVal('--host') || config.captionHost;
const PORT    = parseInt(argVal('--port') || '5555');
const DRY_RUN = args.includes('--dry-run');
const FILTER  = argVal('--filter') || '';

const envFile = path.join(DATA, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) process.env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^"|"$/g, '');
  }
}
const IMMICH_URL = (process.env.IMMICH_URL || '').replace(/\/$/, '');
const API_KEY    = process.env.IMMICH_API_KEY || '';

if (!IMMICH_URL || !API_KEY) { console.error('Missing IMMICH_URL or IMMICH_API_KEY'); process.exit(1); }

const ROOT       = DATA;
const MAP_FILE   = path.join(path.dirname(RAW), 'meta/immich-map.json');   // gitignored: beside _raw/ in the main checkout
const CACHE_FILE = path.join(RAW, 'caption-cache.json');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.heic', '.tiff', '.bmp']);
const SAVE_INTERVAL = 20;

// --- HTTP helpers ---

function captionPost(body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: HOST, port: PORT, path: '/caption', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, res => {
      let out = '';
      res.on('data', c => out += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(out) }); }
        catch { resolve({ status: res.statusCode, body: out }); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function captionGet(urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: HOST, port: PORT, path: urlPath }, res => {
      let out = '';
      res.on('data', c => out += c);
      res.on('end', () => {
        try { resolve(JSON.parse(out)); }
        catch { resolve(out); }
      });
    }).on('error', reject);
  });
}

function immichReq(endpoint, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const lib = IMMICH_URL.startsWith('https') ? https : http;
    const bodyStr = body ? JSON.stringify(body) : null;
    const headers = { 'x-api-key': API_KEY, Accept: 'application/json' };
    if (bodyStr) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(bodyStr); }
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

// --- Immich tag management ---

let tagMap = null; // name → id

async function loadTagMap() {
  if (tagMap) return;
  const { body } = await immichReq('/api/tags');
  tagMap = new Map(JSON.parse(body).map(t => [t.name, t.id]));
}

async function getOrCreateTag(name) {
  await loadTagMap();
  if (tagMap.has(name)) return tagMap.get(name);
  const { body } = await immichReq('/api/tags', 'POST', { name });
  const tag = JSON.parse(body);
  tagMap.set(name, tag.id);
  return tag.id;
}

async function applyTagsToAsset(assetId, tagNames) {
  if (!tagNames.length) return;
  const ids = await Promise.all(tagNames.map(getOrCreateTag));
  // Batch assign per tag
  for (const tagId of ids) {
    await immichReq(`/api/tags/${tagId}/assets`, 'PUT', { ids: [assetId] });
  }
}

// --- Main ---

async function main() {
  if (!fs.existsSync(MAP_FILE)) {
    console.error(`immich-map.json not found at ${MAP_FILE}\nRun immich-upload.js first.`);
    process.exit(1);
  }

  const mapFile = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
  const immichMap = mapFile.assets || mapFile; // "_raw/…" path → assetId
  const cache = fs.existsSync(CACHE_FILE)
    ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
    : {};

  // Build pending list: images with Immich IDs, not yet captioned, matching optional filter
  const allImages = Object.entries(immichMap)
    .filter(([p]) => IMAGE_EXTS.has(path.extname(p).toLowerCase()))
    .filter(([p]) => !FILTER || p.includes(FILTER));

  const pending = allImages.filter(([, id]) => !cache[id]);

  console.log(`Immich map: ${allImages.length} images${FILTER ? ` (filter: "${FILTER}")` : ''}, ${pending.length} pending captioning`);

  if (DRY_RUN || pending.length === 0) {
    if (DRY_RUN) console.log('Dry run — exiting.');
    else console.log('All images already captioned.');
    return;
  }

  // Health check
  console.log(`\nConnecting to caption service at ${HOST}:${PORT}...`);
  try {
    const health = await captionGet('/health');
    console.log(`Service OK — model: ${health.model}, WD14 tags: ${health.wd14_tags}, threshold: ${health.wd14_threshold}`);
  } catch (e) {
    console.error(`Cannot reach caption service: ${e.message}\nIs caption_service.py running on ${HOST}?`);
    process.exit(1);
  }

  let done = 0, errors = 0;

  for (const [relPath, assetId] of pending) {
    const absPath = path.join(RAW, relPath.replace(/^_raw\//, ''));
    if (!fs.existsSync(absPath)) {
      errors++;
      process.stdout.write('M'); // missing file
      continue;
    }

    const b64 = fs.readFileSync(absPath).toString('base64');

    try {
      const { status, body } = await captionPost({ image: b64 });
      if (status !== 200 || !body.caption) throw new Error(`HTTP ${status}: ${JSON.stringify(body)}`);

      await immichReq(`/api/assets/${assetId}`, 'PUT', { description: body.caption });

      if (body.tags?.length) {
        await applyTagsToAsset(assetId, body.tags);
      }

      // beside the image too, where source-dump.js, the viewer and the search index read it (lib/voice.js caption())
      try { fs.writeFileSync(`${absPath}.caption.txt`, `${body.caption}\n`); } catch {}

      cache[assetId] = {
        caption: body.caption,
        tags: body.tags || [],
        captionedAt: new Date().toISOString(),
      };
      done++;
      process.stdout.write('.');
    } catch (e) {
      errors++;
      process.stdout.write('E');
      if (errors <= 5) console.error(`\n  Error on ${relPath}: ${e.message}`);
    }

    if ((done + errors) % SAVE_INTERVAL === 0) {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
    }
  }

  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
  console.log(`\n\nDone. Captioned: ${done}, Errors: ${errors}`);
  console.log(`Caption cache saved: ${CACHE_FILE}`);
}

main().catch(e => { console.error('\nError:', e.message); process.exit(1); });
