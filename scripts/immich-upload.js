#!/usr/bin/env node
// Upload media files from a source directory to Immich.
// Records _raw/ relative path → Immich asset ID in meta/immich-map.json.
// Resumable: files already in the map are skipped.
//
// Usage:
//   node scripts/immich-upload.js <source-dir> [options]
//
// Options:
//   --dry-run              Preview without uploading
//   --concurrency=N        Parallel uploads (default 4)
//   --metadata=<file>      JSON file with per-file tags/albums/description/timestamp
//                          (produced by build-*-metadata.js scripts)
//   --metadata-only        Only upload files present in the metadata file (requires --metadata)
//
// Config via .env: IMMICH_URL, IMMICH_API_KEY

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { DATA, RAW } = require('./lib/paths');

// .env is gitignored, so a worktree of the data repo shares the main checkout's, a few folders up
let envDir = DATA;
while (!fs.existsSync(path.join(envDir, '.env')) && path.dirname(envDir) !== envDir) envDir = path.dirname(envDir);
const envFile = path.join(envDir, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m) process.env[m[1]] = m[2].trim();
  }
}

const IMMICH_URL = (process.env.IMMICH_URL || '').replace(/\/$/, '');
const API_KEY = process.env.IMMICH_API_KEY || '';
const ROOT = DATA;
// "_raw/…" for a file under _raw/ (which, from a worktree, is the main checkout's)
const relOf = (f) => `_raw/${path.relative(RAW, f).replace(/\\/g, '/')}`;
const MAP_PATH = path.join(path.dirname(RAW), 'meta/immich-map.json');   // gitignored: beside _raw/ in the main checkout

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const flags = process.argv.slice(2).filter(a => a.startsWith('--'));
const sourceDir = args[0];
const DRY_RUN = flags.includes('--dry-run');
const concurrencyFlag = flags.find(f => f.startsWith('--concurrency='));
const CONCURRENCY = concurrencyFlag ? parseInt(concurrencyFlag.split('=')[1]) : 4;
const metadataFlag = flags.find(f => f.startsWith('--metadata='));
const METADATA_FILE = metadataFlag ? metadataFlag.split('=').slice(1).join('=') : null;
const METADATA_ONLY = flags.includes('--metadata-only'); // skip files not in metadata file

if (!sourceDir) {
  console.error('Usage: node immich-upload.js <source-dir> [--dry-run] [--concurrency=N] [--metadata=<file>]');
  process.exit(1);
}
if (!IMMICH_URL || !API_KEY) {
  console.error('Missing IMMICH_URL or IMMICH_API_KEY.');
  process.exit(1);
}

const IMAGE_EXTS = new Set(['.jpg','.jpeg','.png','.gif','.webp','.heic','.heif','.tiff','.bmp','.avif']);
const VIDEO_EXTS = new Set(['.mp4','.mov','.avi','.mkv','.webm','.m4v','.3gp']);
const MIME = {
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.gif':'image/gif',
  '.webp':'image/webp','.heic':'image/heic','.heif':'image/heif','.tiff':'image/tiff',
  '.bmp':'image/bmp','.avif':'image/avif','.mp4':'video/mp4','.mov':'video/quicktime',
  '.avi':'video/x-msvideo','.mkv':'video/x-matroska','.webm':'video/webm',
  '.m4v':'video/x-m4v','.3gp':'video/3gpp',
};

// Twitter/X Snowflake IDs encode timestamp in the top 41 bits
const TWITTER_EPOCH = 1288834974657n;
function snowflakeToDate(id) {
  try {
    const ms = (BigInt(id) >> 22n) + TWITTER_EPOCH;
    return new Date(Number(ms)).toISOString();
  } catch { return null; }
}

function getTimestamp(filePath, meta) {
  if (meta?.timestamp) return meta.timestamp;
  const name = path.basename(filePath);
  const m = name.match(/^(\d{15,20})-/);
  if (m) { const ts = snowflakeToDate(m[1]); if (ts) return ts; }
  return fs.statSync(filePath).mtime.toISOString();
}

// The extension a file's first bytes say it should have, for files saved with none or with one that says nothing
// (pictures a phone's text export writes as "part-1234"): the file keeps its name on disk, and is sent to Immich
// under its name plus this extension, since Immich goes by the name.
function sniffExt(filePath) {
  let b;
  try { const fd = fs.openSync(filePath, 'r'); b = Buffer.alloc(16); fs.readSync(fd, b, 0, 16, 0); fs.closeSync(fd); } catch { return ''; }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (b.toString('latin1', 0, 4) === 'GIF8') return '.gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  if (b.toString('latin1', 4, 8) === 'ftyp') {
    const brand = b.toString('latin1', 8, 12);
    if (/^(heic|heix|mif1|hevc)$/.test(brand)) return '.heic';
    if (brand === 'avif') return '.avif';
    if (/^3gp/.test(brand)) return '.3gp';
    if (/^qt/.test(brand)) return '.mov';
    return '.mp4';
  }
  return '';
}
// A file's extension as the lists below know it, else what its bytes say
const extOf = (filePath) => { const e = path.extname(filePath).toLowerCase(); return IMAGE_EXTS.has(e) || VIDEO_EXTS.has(e) ? e : sniffExt(filePath); };

function walk(dir) {
  const files = [];
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) { files.push(...walk(p)); continue; }
    if (/\.txt$/i.test(f)) continue;                     // captions and transcripts written beside media
    if (extOf(p)) files.push(p);
  }
  return files;
}

const DISK_LIMIT = 5 * 1024 * 1024 * 1024; // 5 GB — stop uploading below this

function formatBytes(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${(bytes / 1e6).toFixed(0)} MB`;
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

function uploadAsset(filePath, deviceAssetId, mimeType, timestamp) {
  return new Promise((resolve, reject) => {
    const fileData = fs.readFileSync(filePath);
    const known = path.extname(filePath).toLowerCase();
    const filename = path.basename(filePath) + (IMAGE_EXTS.has(known) || VIDEO_EXTS.has(known) ? '' : extOf(filePath));
    const boundary = '----SoulDoxBoundary' + Date.now() + Math.random().toString(36).slice(2);
    const field = (name, value) =>
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
    const body = Buffer.concat([
      // Immich v3 removed deviceAssetId/deviceId from uploads; deviceAssetId is still used locally as the map key.
      field('fileCreatedAt', timestamp),
      field('fileModifiedAt', timestamp),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="assetData"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`),
      fileData,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const lib = IMMICH_URL.startsWith('https') ? https : http;
    const req = lib.request(`${IMMICH_URL}/api/assets`, {
      method: 'POST',
      headers: { 'x-api-key': API_KEY, 'Accept': 'application/json', 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length }
    }, res => {
      let data = ''; res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

// ── Tag/album management ──────────────────────────────────────────────────────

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
  return new Map(JSON.parse(body).map(a => [a.albumName, a.id]));
}

async function ensureAlbum(name, albumMap) {
  if (albumMap.has(name)) return albumMap.get(name);
  const { body } = await apiRequest('/api/albums', 'POST', { albumName: name, assetIds: [] });
  const album = JSON.parse(body);
  albumMap.set(name, album.id);
  return album.id;
}

async function applyMetadata(assetId, meta, tagMap, albumMap) {
  const ops = [];

  // Tags
  for (const tagName of (meta.tags || [])) {
    const tagId = await ensureTag(tagName, tagMap);
    ops.push(apiRequest(`/api/tags/${tagId}/assets`, 'PUT', { ids: [assetId] }));
  }

  // Albums
  for (const albumName of (meta.albums || [])) {
    const albumId = await ensureAlbum(albumName, albumMap);
    ops.push(apiRequest(`/api/albums/${albumId}/assets`, 'PUT', { ids: [assetId] }));
  }

  // Description
  if (meta.description) {
    ops.push(apiRequest(`/api/assets/${assetId}`, 'PUT', { description: meta.description }));
  }

  await Promise.all(ops);
}

async function checkDiskSpace() {
  try {
    const { status, body } = await apiRequest('/api/server/storage');
    if (status !== 200) return null;
    const info = JSON.parse(body);
    return typeof info.diskAvailableRaw === 'number' ? info.diskAvailableRaw : null;
  } catch { return null; }
}

// Atomic merge-write: write to temp file then rename so concurrent processes
// never see a partial write. Each process only stomps its own keys.
function saveMap(immichMap) {
  const current = fs.existsSync(MAP_PATH)
    ? JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'))
    : { assets: {} };
  if (!current.assets) current.assets = {};
  Object.assign(current.assets, immichMap.assets);
  const tmp = MAP_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(current, null, 2));
  try {
    fs.renameSync(tmp, MAP_PATH);
  } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EBUSY') {
      // Windows: file locked — fall back to direct overwrite
      fs.writeFileSync(MAP_PATH, JSON.stringify(current, null, 2));
      try { fs.unlinkSync(tmp); } catch {}
    } else { throw e; }
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  if (DRY_RUN) console.log('[DRY RUN] No files will be uploaded.\n');

  const absSourceDir = path.resolve(sourceDir);
  if (!fs.existsSync(absSourceDir)) { console.error(`Directory not found: ${absSourceDir}`); process.exit(1); }

  // Load metadata if provided
  let fileMetadata = null;
  if (METADATA_FILE) {
    const mpath = path.resolve(METADATA_FILE);
    if (!fs.existsSync(mpath)) { console.error(`Metadata file not found: ${mpath}`); process.exit(1); }
    fileMetadata = JSON.parse(fs.readFileSync(mpath, 'utf8'));
    console.log(`Loaded metadata for ${Object.keys(fileMetadata).length} files`);
  }

  console.log(`Scanning: ${absSourceDir}`);
  const files = walk(absSourceDir);
  console.log(`Found ${files.length} media files`);

  const immichMap = fs.existsSync(MAP_PATH)
    ? JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'))
    : { assets: {}, deletedDuplicates: {} };
  if (!immichMap.assets) immichMap.assets = {};

  const toUpload = files.filter(f => {
    const rel = relOf(f);
    if (immichMap.assets[rel]) return false;
    if (METADATA_ONLY && fileMetadata && !fileMetadata[rel]) return false;
    return true;
  });

  const alreadyDone = files.filter(f => immichMap.assets[relOf(f)]).length;
  const excluded = files.length - toUpload.length - alreadyDone;
  console.log(`Already uploaded: ${alreadyDone}`);
  if (excluded > 0) console.log(`Excluded (not in metadata): ${excluded}`);
  console.log(`To upload: ${toUpload.length}`);
  if (DRY_RUN || toUpload.length === 0) { if (toUpload.length === 0) console.log('Nothing to do.'); return; }
  console.log(`Concurrency: ${CONCURRENCY}`);

  // Pre-load tags and albums if we have metadata to apply
  let tagMap = new Map(), albumMap = new Map();
  if (fileMetadata) {
    console.log('Loading existing tags and albums…');
    [tagMap, albumMap] = await Promise.all([loadTags(), loadAlbums()]);
    console.log(`  ${tagMap.size} tags, ${albumMap.size} albums loaded\n`);
  } else {
    console.log('');
  }

  // Check disk space before starting
  const initialDisk = await checkDiskSpace();
  if (initialDisk !== null && initialDisk < DISK_LIMIT) {
    console.error(`\nDisk space too low to start: ${formatBytes(initialDisk)} available (need > 5 GB). Free space and retry.`);
    process.exit(2);
  }
  if (initialDisk !== null) console.log(`Disk available: ${formatBytes(initialDisk)}\n`);

  let done = 0, dupes = 0, failed = 0;
  let diskSpaceLow = false;
  const startTime = Date.now();
  const failures = [];

  async function processFile(filePath) {
    const relPath = relOf(filePath);
    const ext = extOf(filePath);
    const mimeType = MIME[ext] || 'application/octet-stream';
    const meta = fileMetadata?.[relPath] || null;
    const timestamp = getTimestamp(filePath, meta);

    let assetId = null;
    try {
      const { status, body } = await uploadAsset(filePath, relPath, mimeType, timestamp);
      if (status === 200 || status === 201) {
        const asset = JSON.parse(body);
        assetId = asset.id;
        immichMap.assets[relPath] = assetId;
        if (asset.status === 'duplicate') dupes++;
        done++;
      } else if (status === 409) {
        try { const a = JSON.parse(body); if (a.id) { assetId = a.id; immichMap.assets[relPath] = assetId; } } catch {}
        dupes++; done++;
      } else {
        failed++;
        failures.push({ file: relPath, status, msg: body.slice(0, 120) });
      }
    } catch (e) {
      failed++;
      failures.push({ file: relPath, error: e.message });
    }

    // Apply metadata if we have it and upload succeeded
    if (assetId && meta && !DRY_RUN) {
      try { await applyMetadata(assetId, meta, tagMap, albumMap); } catch (e) {
        console.error(`\n  Metadata failed for ${relPath}: ${e.message}`);
      }
    }

    const total = done + failed;
    const elapsed = (Date.now() - startTime) / 1000;
    const rate = total / elapsed;
    const eta = rate > 0 ? Math.round((toUpload.length - total) / rate) : '?';
    process.stdout.write(`\r  ${total}/${toUpload.length} — ${done} ok (${dupes} dupes), ${failed} failed — ${Math.round(rate * 10) / 10}/s ETA ${eta}s    `);

    if (total % 100 === 0) saveMap(immichMap);
  }

  let batchNum = 0;
  const diskCheckEvery = Math.ceil(100 / CONCURRENCY);
  for (let i = 0; i < toUpload.length; i += CONCURRENCY) {
    if (diskSpaceLow) break;
    await Promise.all(toUpload.slice(i, i + CONCURRENCY).map(processFile));
    batchNum++;
    if (batchNum % diskCheckEvery === 0) {
      const avail = await checkDiskSpace();
      if (avail !== null && avail < DISK_LIMIT) {
        diskSpaceLow = true;
        saveMap(immichMap);
        console.log(`\n\nStopped: disk space low — ${formatBytes(avail)} remaining (limit: 5 GB).`);
        console.log(`Free space on the Immich server (empty Immich trash, remove files) then re-run to resume.`);
        console.log(`\n${done} uploaded (${dupes} dupes), ${failed} failed so far.`);
        process.exit(2);
      }
    }
  }

  saveMap(immichMap);
  console.log(`\n\nDone. ${done} uploaded (${dupes} dupes), ${failed} failed.`);
  if (failures.length > 0) {
    console.log(`\nFirst ${Math.min(failures.length, 20)} failures:`);
    for (const f of failures.slice(0, 20))
      console.log(`  ${f.file}: ${f.status ? `HTTP ${f.status}` : f.error} ${f.msg || ''}`);
    if (failures.length > 20) console.log(`  ...and ${failures.length - 20} more`);
  }
  console.log(`\nMap saved to ${MAP_PATH}`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
