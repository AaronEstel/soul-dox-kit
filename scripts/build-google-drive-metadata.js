#!/usr/bin/env node
// Build metadata JSON for Google Drive Takeout to use with immich-upload.js.
// Drive exports have no sidecar JSONs — uses file mtime for timestamp and
// derives album names from the folder path within the Drive root.
// Outputs: meta/upload-metadata-google-drive.json
//
// Usage: node scripts/build-google-drive-metadata.js [--drive-dir=<path>]

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-google-drive.json');

const dirFlag = process.argv.slice(2).find(a => a.startsWith('--drive-dir='));
const DRIVE_DIR = dirFlag
  ? path.resolve(dirFlag.split('=').slice(1).join('='))
  : path.join(ROOT, '_raw/google/extracted/Takeout/Drive');

const MEDIA_EXTS = new Set(['.jpg','.jpeg','.png','.gif','.webp','.mp4','.mov','.heic','.heif','.avi','.mkv','.3gp','.m4v']);

function relPath(absPath) {
  return absPath.slice(ROOT.length + 1).replace(/\\/g, '/');
}

function walkMedia(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkMedia(full));
    else if (MEDIA_EXTS.has(path.extname(entry.name).toLowerCase())) results.push(full);
  }
  return results;
}

if (!fs.existsSync(DRIVE_DIR)) {
  console.error(`Drive directory not found: ${DRIVE_DIR}`);
  process.exit(1);
}

const metadata = {};
const files = walkMedia(DRIVE_DIR);
console.log(`Found ${files.length} media files in Drive export`);

for (const filePath of files) {
  const rel = relPath(filePath);
  const stat = fs.statSync(filePath);

  // Derive album path: everything between DRIVE_DIR and the file itself
  const subPath = filePath.slice(DRIVE_DIR.length + 1);
  const parts = subPath.split(path.sep);
  // Top-level folder is album name; deeper nesting becomes sub-album
  const albumSegments = parts.slice(0, -1); // exclude filename

  metadata[rel] = {
    timestamp: stat.mtime.toISOString(),
    tags: ['google-drive'],
    albums: ['google-drive'],
  };

  if (albumSegments.length > 0) {
    const albumName = `google-drive/${albumSegments.join('/')}`;
    metadata[rel].albums.push(albumName);
  }
}

console.log(`Total: ${Object.keys(metadata).length} files`);
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(metadata, null, 2));
console.log(`Written to ${OUT_PATH}`);
console.log(`\nNext step: node scripts/immich-upload.js "${DRIVE_DIR}" --metadata=meta/upload-metadata-google-drive.json`);
