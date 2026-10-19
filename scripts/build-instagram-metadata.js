#!/usr/bin/env node
// Build metadata JSON for the Instagram export to use with immich-upload.js.
// Outputs: meta/upload-metadata-instagram.json
//
// Usage: node scripts/build-instagram-metadata.js

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

const ROOT = DATA;
const IG_ROOT = path.join(ROOT, '_raw/instagram/extracted');
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-instagram.json');

function fixEncoding(str) {
  if (!str) return str;
  try { return Buffer.from(str, 'latin1').toString('utf8'); } catch { return str; }
}

function relPath(absPath) {
  return absPath.slice(ROOT.length + 1).replace(/\\/g, '/');
}

function tsToIso(unixSeconds) {
  return new Date(unixSeconds * 1000).toISOString();
}

const metadata = {};

function ensure(filePath) {
  const rel = relPath(filePath);
  if (!metadata[rel]) metadata[rel] = { tags: [], albums: [] };
  return metadata[rel];
}

function addTag(filePath, tag) {
  const m = ensure(filePath); if (!m.tags.includes(tag)) m.tags.push(tag);
}

function addAlbum(filePath, album) {
  const m = ensure(filePath); if (!m.albums.includes(album)) m.albums.push(album);
}

// ── Posts / reels / stories from media JSONs ──────────────────────────────────

const MEDIA_JSONS = [
  'your_instagram_activity/media/posts_1.json',
  'your_instagram_activity/media/posts.json',
  'your_instagram_activity/media/reels.json',
  'your_instagram_activity/media/stories.json',
  'your_instagram_activity/media/other_content.json',
];

for (const rel of MEDIA_JSONS) {
  const jsonPath = path.join(IG_ROOT, rel);
  if (!fs.existsSync(jsonPath)) continue;
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const items = Array.isArray(data) ? data : (data.media || []);

  // Each item may have a .media[] array or be a media item directly
  const mediaItems = [];
  for (const item of items) {
    if (item.uri) mediaItems.push(item);
    if (Array.isArray(item.media)) mediaItems.push(...item.media);
  }

  for (const item of mediaItems) {
    if (!item.uri) continue;
    const absPath = path.join(IG_ROOT, item.uri);
    if (!fs.existsSync(absPath)) continue;

    const m = ensure(absPath);
    if (item.creation_timestamp) m.timestamp = tsToIso(item.creation_timestamp);
    const caption = fixEncoding(item.title || '');
    if (caption) m.description = caption;

    // Determine album from path segment
    const segment = item.uri.split('/')[1]; // posts, reels, stories, etc.
    addTag(absPath, 'instagram');
    addTag(absPath, 'posted');
    addAlbum(absPath, 'instagram');
    if (segment && segment !== 'posts') addAlbum(absPath, `instagram/${segment}`);
  }
}

// ── Fallback: any media/ files not yet covered by a JSON ─────────────────────

const mediaRoot = path.join(IG_ROOT, 'media');
const MEDIA_EXTS = new Set(['.jpg','.jpeg','.png','.gif','.webp','.mp4','.mov','.webm']);
function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) results.push(...walkFiles(p));
    else if (MEDIA_EXTS.has(path.extname(f).toLowerCase())) results.push(p);
  }
  return results;
}

if (fs.existsSync(mediaRoot)) {
  let extra = 0;
  for (const filePath of walkFiles(mediaRoot)) {
    const rel = relPath(filePath);
    if (metadata[rel]) continue;
    const segment = filePath.slice(mediaRoot.length + 1).split(path.sep)[0];
    addTag(filePath, 'instagram');
    addTag(filePath, 'posted');
    addAlbum(filePath, 'instagram');
    if (segment && segment !== 'posts') addAlbum(filePath, `instagram/${segment}`);
    extra++;
  }
  if (extra > 0) console.log(`Fallback media/ coverage: ${extra} files`);
}

// ── DM media ──────────────────────────────────────────────────────────────────

const msgBase = path.join(IG_ROOT, 'your_instagram_activity/messages/inbox');
if (fs.existsSync(msgBase)) {
  let threadCount = 0, mediaCount = 0;
  for (const thread of fs.readdirSync(msgBase)) {
    const threadPath = path.join(msgBase, thread);
    if (!fs.statSync(threadPath).isDirectory()) continue;

    const msgFile = fs.readdirSync(threadPath).find(f => f.endsWith('.json'));
    let threadTitle = '';
    if (msgFile) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(threadPath, msgFile), 'utf8'));
        threadTitle = fixEncoding(j.title || '');
        if (!threadTitle) {
          const others = (j.participants || [])
            .map(p => fixEncoding(p.name || ''))
            .filter(n => n && !config.owner.displayNames.includes(n));
          threadTitle = others[0] || thread.replace(/_\d+$/, '').replace(/_/g, ' ');
        }
      } catch {}
    }
    if (!threadTitle) threadTitle = thread.replace(/_\d+$/, '').replace(/_/g, ' ');

    const albumName = `instagram/messenger/${threadTitle}`;

    for (const sub of ['photos', 'videos', 'audio']) {
      const subPath = path.join(threadPath, sub);
      if (!fs.existsSync(subPath)) continue;
      for (const file of fs.readdirSync(subPath)) {
        const filePath = path.join(subPath, file);
        if (!fs.statSync(filePath).isFile()) continue;
        addTag(filePath, 'instagram');
        addTag(filePath, 'chat');
        addAlbum(filePath, 'instagram');
        addAlbum(filePath, albumName);
        mediaCount++;
      }
    }
    threadCount++;
  }
  console.log(`Messenger: ${threadCount} threads, ${mediaCount} media files`);
}

// ── Write output ──────────────────────────────────────────────────────────────

const total = Object.keys(metadata).length;
console.log(`Total files with metadata: ${total}`);
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(metadata, null, 2));
console.log(`Written to ${OUT_PATH}`);
