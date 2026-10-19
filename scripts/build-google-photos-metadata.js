#!/usr/bin/env node
// Build metadata JSON for Google Photos Takeout exports to use with immich-upload.js.
// Reads JSON sidecar files alongside each photo/video to extract photoTakenTime,
// description, GPS, and album membership.
// Outputs: meta/upload-metadata-google.json
//
// Usage: node scripts/build-google-photos-metadata.js [--photos-dir=<path>]
//
// Default photos dir: _raw/google/extracted/Takeout/Google Photos

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-google.json');

const dirFlag = process.argv.slice(2).find(a => a.startsWith('--photos-dir='));
const PHOTOS_DIR = dirFlag
  ? path.resolve(dirFlag.split('=').slice(1).join('='))
  : path.join(ROOT, '_raw/google/extracted/Takeout/Google Photos');

const MEDIA_EXTS = new Set(['.jpg','.jpeg','.png','.gif','.webp','.mp4','.mov','.heic','.heif','.avi','.mkv','.3gp','.m4v']);

function relPath(absPath) {
  return absPath.slice(ROOT.length + 1).replace(/\\/g, '/');
}

function tsToIso(unixSeconds) {
  return new Date(parseInt(unixSeconds, 10) * 1000).toISOString();
}

// Google Takeout sidecar naming rules:
//   Standard:  photo.jpg → photo.jpg.supplemental-metadata.json
//   Alternate: photo.jpg → photo.jpg.json  (older exports)
//   Truncated: Google truncates the ENTIRE sidecar stem to 46 chars before .json
//              e.g. "very_long_filename.jpg.supplemental-metad.json"
//              or   "very_long_filename_at_47ch.jp.json" (if even the filename is long)
//
// Strategy: build a per-directory index of JSON filenames, then match by prefix.
const dirJsonIndex = new Map(); // dirPath → Set<jsonBasename>

function getDirJsonIndex(dirPath) {
  if (dirJsonIndex.has(dirPath)) return dirJsonIndex.get(dirPath);
  const set = new Set();
  if (fs.existsSync(dirPath)) {
    for (const f of fs.readdirSync(dirPath)) {
      if (f.endsWith('.json')) set.add(f);
    }
  }
  dirJsonIndex.set(dirPath, set);
  return set;
}

function findSidecar(filePath) {
  const dir = path.dirname(filePath);
  const filename = path.basename(filePath); // e.g. "photo.jpg"
  const jsonFiles = getDirJsonIndex(dir);

  // Direct matches first (full name + suffix, case-insensitive on ext)
  for (const suffix of ['.supplemental-metadata.json', '.json']) {
    const candidate = filename + suffix;
    if (jsonFiles.has(candidate)) return path.join(dir, candidate);
  }

  // Truncated: sidecar stem is max 46 chars. Try matching by prefix of filename.
  // The stem starts with the image filename (possibly truncated).
  // We search for any JSON file whose name starts with the first min(46, len) chars of filename.
  const prefix46 = filename.slice(0, 46);
  const prefix45 = filename.slice(0, 45);
  const prefix44 = filename.slice(0, 44);
  for (const j of jsonFiles) {
    if (j.startsWith(prefix46) || j.startsWith(prefix45) || j.startsWith(prefix44)) {
      return path.join(dir, j);
    }
  }

  return null;
}

// Walk directory, return all media files
function walkMedia(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMedia(full));
    } else if (MEDIA_EXTS.has(path.extname(entry.name).toLowerCase())) {
      results.push(full);
    }
  }
  return results;
}

if (!fs.existsSync(PHOTOS_DIR)) {
  console.error(`Photos directory not found: ${PHOTOS_DIR}`);
  process.exit(1);
}

// Load existing metadata to merge (so we can run per-zip and accumulate)
const existing = fs.existsSync(OUT_PATH)
  ? JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'))
  : {};
const metadata = { ...existing };

let total = 0, withSidecar = 0, withTimestamp = 0, withGeo = 0, noSidecar = 0;

// List album folders (one level deep = album name)
const albumDirs = fs.readdirSync(PHOTOS_DIR, { withFileTypes: true })
  .filter(e => e.isDirectory())
  .map(e => e.name);

console.log(`Found ${albumDirs.length} album folders`);
console.log(`Scanning media files…`);

for (const albumName of albumDirs) {
  const albumPath = path.join(PHOTOS_DIR, albumName);
  const files = walkMedia(albumPath);

  for (const filePath of files) {
    const rel = relPath(filePath);

    // Don't overwrite already-loaded entries from previous zip passes
    if (!metadata[rel]) metadata[rel] = { tags: [], albums: [] };
    const m = metadata[rel];

    // Determine tags and albums from album folder name
    const isYearAlbum = /^Photos from \d{4}$/.test(albumName);
    const isNSFW = /nsfw/i.test(albumName);

    if (!m.tags.includes('google-photos')) m.tags.push('google-photos');
    if (isNSFW && !m.tags.includes('nsfw')) m.tags.push('nsfw');
    if (!m.albums.includes('google-photos')) m.albums.push('google-photos');

    // Named albums (not year-based) get their own album
    if (!isYearAlbum) {
      const albumSlug = `google-photos/${albumName.trim()}`;
      if (!m.albums.includes(albumSlug)) m.albums.push(albumSlug);
    }

    // Read sidecar for timestamp, description, GPS
    const sidecarPath = findSidecar(filePath);
    if (sidecarPath) {
      withSidecar++;
      try {
        const meta = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));

        // Prefer photoTakenTime over creationTime
        const ts = meta.photoTakenTime?.timestamp || meta.creationTime?.timestamp;
        if (ts && ts !== '0') {
          m.timestamp = tsToIso(ts);
          withTimestamp++;
        }

        if (meta.description) m.description = meta.description;

        // GPS (skip zero coordinates)
        const geo = meta.geoData || meta.geoDataExif;
        if (geo && (Math.abs(geo.latitude) > 0.001 || Math.abs(geo.longitude) > 0.001)) {
          m.latitude = geo.latitude;
          m.longitude = geo.longitude;
          withGeo++;
        }
      } catch { /* malformed JSON, skip */ }
    } else {
      noSidecar++;
    }

    total++;
  }
}

console.log(`\nProcessed: ${total} media files`);
console.log(`  With sidecar: ${withSidecar}, no sidecar: ${noSidecar}`);
console.log(`  With timestamp: ${withTimestamp}, with GPS: ${withGeo}`);
console.log(`  Total entries in output (including prior runs): ${Object.keys(metadata).length}`);

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(metadata, null, 2));
console.log(`\nWritten to ${OUT_PATH}`);
console.log(`\nNext step: node scripts/immich-upload.js "${PHOTOS_DIR}" --metadata=meta/upload-metadata-google.json`);
