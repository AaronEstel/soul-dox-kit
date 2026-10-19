#!/usr/bin/env node
// Build metadata JSON for Google Flow Takeout export to use with immich-upload.js.
// Files are UUID-named with no prompt/sidecar metadata — uses file mtime for
// timestamp. Separates images and videos into sub-albums.
// Outputs: meta/upload-metadata-flow.json
//
// Note: Google Takeout does not include prompt text for Flow-generated media.
//
// Usage: node scripts/build-flow-metadata.js [--flow-dir=<path>]

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-flow.json');

const dirFlag = process.argv.slice(2).find(a => a.startsWith('--flow-dir='));
const FLOW_DIR = dirFlag
  ? path.resolve(dirFlag.split('=').slice(1).join('='))
  : path.join(ROOT, '_raw/google/extracted/Takeout/Flow');

const IMAGE_EXTS = new Set(['.jpg','.jpeg','.png','.gif','.webp','.heic','.heif']);
const VIDEO_EXTS = new Set(['.mp4','.mov','.avi','.mkv','.webm','.m4v','.3gp']);

function relPath(absPath) {
  return absPath.slice(ROOT.length + 1).replace(/\\/g, '/');
}

if (!fs.existsSync(FLOW_DIR)) {
  console.error(`Flow directory not found: ${FLOW_DIR}`);
  process.exit(1);
}

const metadata = {};
let images = 0, videos = 0;

for (const entry of fs.readdirSync(FLOW_DIR, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const ext = path.extname(entry.name).toLowerCase();
  const isImage = IMAGE_EXTS.has(ext);
  const isVideo = VIDEO_EXTS.has(ext);
  if (!isImage && !isVideo) continue;

  const filePath = path.join(FLOW_DIR, entry.name);
  const rel = relPath(filePath);
  const stat = fs.statSync(filePath);

  const subAlbum = isVideo ? 'flow/videos' : 'flow/images';

  metadata[rel] = {
    timestamp: stat.mtime.toISOString(),
    tags: ['flow', 'google-flow', isVideo ? 'generated-video' : 'generated-image'],
    albums: ['flow', subAlbum],
  };

  if (isImage) images++; else videos++;
}

console.log(`Flow: ${images} images, ${videos} videos`);
console.log(`Total: ${Object.keys(metadata).length} files`);
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(metadata, null, 2));
console.log(`Written to ${OUT_PATH}`);
console.log(`\nNext step: node scripts/immich-upload.js "${FLOW_DIR}" --metadata=meta/upload-metadata-flow.json`);
