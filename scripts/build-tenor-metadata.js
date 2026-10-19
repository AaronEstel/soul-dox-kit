#!/usr/bin/env node
// Build Immich upload metadata for Tenor GIF uploads.
// Each upload-{id}.json sidecar contains id + user_tags.
// Output: meta/upload-metadata-tenor.json

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const TENOR_DIR = path.join(ROOT, '_raw/google/extracted/Takeout/Tenor/Uploads');
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-tenor.json');

const files = fs.readdirSync(TENOR_DIR).filter(f => f.endsWith('-original.gif'));
console.log(`Found ${files.length} Tenor GIFs`);

const output = {};
let matched = 0;

for (const file of files) {
  const id = file.match(/^upload-(\d+)-original\.gif$/)?.[1];
  if (!id) continue;

  const sidecarPath = path.join(TENOR_DIR, `upload-${id}.json`);
  const sidecar = fs.existsSync(sidecarPath) ? JSON.parse(fs.readFileSync(sidecarPath, 'utf8')) : {};

  const relPath = `_raw/google/extracted/Takeout/Tenor/Uploads/${file}`;
  const userTags = sidecar.user_tags || [];

  output[relPath] = {
    tags: ['tenor', ...userTags],
    albums: ['tenor/uploads'],
  };
  matched++;
}

fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
console.log(`Wrote metadata for ${matched} files → ${OUT_PATH}`);
