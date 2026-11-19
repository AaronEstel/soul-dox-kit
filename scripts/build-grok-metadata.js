#!/usr/bin/env node
// Build Immich upload metadata for all Grok assets:
//   - _raw/Grok/extracted/assets/   (export dump — mix of generated + user uploads)
//   - _raw/Grok/imagine download/   (manually downloaded — imagine_*.jpg + generated_video_*.mp4)
//   - _raw/Grok/generated/          (a later download of the whole library; only files not in imagine download/)
//
// Uses media_posts from prod-grok-backend.json to get timestamps and prompts.
// Asset UUIDs that match media_post IDs are Grok Imagine generated images.
// The rest are user-uploaded images from Grok conversations.
//
// Output: meta/upload-metadata-grok.json

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const ASSETS_DIR = path.join(ROOT, '_raw/Grok/extracted/assets');
const IMAGINE_DIR = path.join(ROOT, '_raw/Grok/imagine download');
const GENERATED_DIR = path.join(ROOT, '_raw/Grok/generated');
const GROK_DIR = path.join(ROOT, '_raw/Grok/extracted/ttl/30d/export_data');
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-grok.json');

// ── Load media_posts → lookup by id ──────────────────────────────────────────
const uuidDir = fs.readdirSync(GROK_DIR).find(d => fs.statSync(path.join(GROK_DIR, d)).isDirectory()) || '';
const backend = JSON.parse(fs.readFileSync(path.join(GROK_DIR, uuidDir, 'prod-grok-backend.json'), 'utf8'));

const postById = {};
for (const post of (backend.media_posts || [])) {
  postById[post.id] = post;
}
console.log(`Media posts loaded: ${Object.keys(postById).length}`);

function descFromPost(post) {
  if (!post) return null;
  const prompt = post.original_prompt?.trim();
  if (prompt) return `Grok Imagine: ${prompt.slice(0, 200)}`;
  return null;
}

const output = {};
let genCount = 0, uploadCount = 0, videoCount = 0;

// ── imagine download/ ─────────────────────────────────────────────────────────
const imagineFiles = fs.existsSync(IMAGINE_DIR) ? fs.readdirSync(IMAGINE_DIR) : [];

// Track UUIDs seen in imagine download to avoid tagging assets/ duplicates as uploads
const imagineUUIDs = new Set();

let skippedOther = 0;
for (const file of imagineFiles) {
  // Skip Windows-created duplicates and non-media files
  if (/ \(\d+\)/.test(file)) continue;
  if (file.endsWith('.ps1') || file.endsWith('.txt')) continue;

  // Non-prefixed files (numeric names) are user-uploaded source images for animation
  const isGrokFile = file.startsWith('imagine_') || file.startsWith('generated_video_');
  if (!isGrokFile) {
    // Include as animate-source uploads — no UUID match possible, just tag and album
    if (/\.(jpg|jpeg|png|webp|gif)$/i.test(file)) {
      output[`_raw/Grok/imagine download/${file}`] = {
        tags: ['grok', 'grok-upload', 'grok-animate-source'],
        albums: ['grok/animate-source'],
      };
    }
    skippedOther++;
    continue;
  }

  const filePath = path.join(IMAGINE_DIR, file);
  if (!fs.existsSync(filePath)) continue;
  const relPath = `_raw/Grok/imagine download/${file}`;

  if (file.startsWith('imagine_') && file.endsWith('.jpg')) {
    const uuid = file.replace('imagine_', '').replace('.jpg', '');
    imagineUUIDs.add(uuid);
    const post = postById[uuid];
    const entry = {
      tags: ['grok', 'grok-imagine', 'generated-image'],
      albums: ['grok/imagine-generated'],
    };
    if (post?.create_time) entry.timestamp = post.create_time;
    const desc = descFromPost(post);
    if (desc) entry.description = desc;
    output[relPath] = entry;
    genCount++;

  } else if (file.startsWith('generated_video_') && (file.endsWith('.mp4') || file.endsWith('.webm'))) {
    const uuid = file.replace('generated_video_', '').replace(/\.(mp4|webm)$/, '');
    const post = postById[uuid];
    const entry = {
      tags: ['grok', 'grok-aurora', 'generated-video'],
      albums: ['grok/aurora-generated'],
    };
    if (post?.create_time) entry.timestamp = post.create_time;
    const desc = descFromPost(post);
    if (desc) entry.description = desc;
    output[relPath] = entry;
    videoCount++;
  }
}

// ── generated/ ────────────────────────────────────────────────────────────────
// A later full download of the library (imagine_* + generated_video_<id>.mp4, beside _manifest.json), and of the
// Imagine posts it didn't list (imagine_*, and edited_image_* for edits of an uploaded picture; _manifest-unsaved-posts.json).
// Files already in imagine download/ under the same name are the same bytes, so only the rest are added.
let generatedNew = 0;
if (fs.existsSync(GENERATED_DIR)) {
  for (const file of fs.readdirSync(GENERATED_DIR)) {
    if (imagineFiles.includes(file)) continue;
    const m = file.match(/^(imagine|edited_image|generated_video)_([0-9a-f-]{36})\.(jpg|png|webp|mp4)$/);
    if (!m) continue;
    const post = postById[m[2]];
    const entry = m[1] === 'generated_video'
      ? { tags: ['grok', 'grok-aurora', 'generated-video'], albums: ['grok/aurora-generated'] }
      : { tags: ['grok', 'grok-imagine', 'generated-image', ...(m[1] === 'edited_image' ? ['grok-edit'] : [])], albums: ['grok/imagine-generated'] };
    if (post?.create_time) entry.timestamp = post.create_time;
    const desc = descFromPost(post);
    if (desc) entry.description = desc;
    output[`_raw/Grok/generated/${file}`] = entry;
    if (m[1] === 'generated_video') videoCount++; else imagineUUIDs.add(m[2]);
    generatedNew++;
  }
}

// ── extracted/assets/ ─────────────────────────────────────────────────────────
const assetFiles = fs.readdirSync(ASSETS_DIR).filter(f => /\.(jpg|jpeg|webp|png)$/i.test(f));

let assetsGenerated = 0, assetsUploaded = 0, assetsDupe = 0;
for (const file of assetFiles) {
  const uuid = file.replace(/\.(jpg|jpeg|webp|png)$/i, '');
  const relPath = `_raw/Grok/extracted/assets/${file}`;
  const post = postById[uuid];

  if (post) {
    // Generated image — if also in imagine download, it'll dedupe in Immich, but include for completeness
    if (imagineUUIDs.has(uuid)) assetsDupe++;
    const entry = {
      tags: ['grok', 'grok-imagine', 'generated-image'],
      albums: ['grok/imagine-generated'],
    };
    if (post.create_time) entry.timestamp = post.create_time;
    const desc = descFromPost(post);
    if (desc) entry.description = desc;
    output[relPath] = entry;
    assetsGenerated++;
  } else {
    // No matching media_post → user-uploaded image from a Grok conversation
    output[relPath] = {
      tags: ['grok', 'grok-upload'],
      albums: ['grok/uploads'],
    };
    assetsUploaded++;
    uploadCount++;
  }
}

genCount += assetsGenerated;

fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));

console.log(`\nOutput: ${Object.keys(output).length} files → ${OUT_PATH}`);
console.log(`  Generated images (imagine/): ${imagineUUIDs.size}`);
console.log(`  Generated videos (aurora):   ${videoCount}`);
console.log(`  New in generated/:           ${generatedNew}`);
console.log(`  Assets - generated:          ${assetsGenerated} (${assetsDupe} also in imagine download, will dedupe)`);
console.log(`  Assets - user uploads:       ${assetsUploaded}`);
if (skippedOther > 0) {
  console.log(`  Animate-source uploads:      ${skippedOther} (user-uploaded images for animation, no timestamp data)`);
}
