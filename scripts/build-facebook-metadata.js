#!/usr/bin/env node
// Build a metadata JSON for the Facebook export to use with immich-upload.js.
// Outputs: meta/upload-metadata-facebook.json
//
// For each media file in the export, records:
//   timestamp  — from creation_timestamp in album JSON (falls back to file mtime)
//   description — caption/description from album JSON
//   tags        — ["facebook"] for all; additionally ["chat"] for messenger
//   albums      — ["facebook"] for all; plus ["facebook/<album>"] or
//                 ["facebook/messenger/<thread>"] as appropriate
//
// Usage: node scripts/build-facebook-metadata.js

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

const ROOT = DATA;
const FB_ROOT = path.join(ROOT, '_raw/facebook/extracted');
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-facebook.json');

// Facebook exports have mojibake: latin1 bytes decoded as if they were latin1
// when they're actually UTF-8. Fix by re-interpreting as UTF-8.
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

// Walk a directory, return all files
function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) results.push(...walkFiles(p));
    else results.push(p);
  }
  return results;
}

const metadata = {}; // relPath → { timestamp, description, tags, albums }

function ensure(filePath) {
  const rel = relPath(filePath);
  if (!metadata[rel]) metadata[rel] = { tags: [], albums: [] };
  return metadata[rel];
}

function addTag(filePath, tag) {
  const m = ensure(filePath);
  if (!m.tags.includes(tag)) m.tags.push(tag);
}

function addAlbum(filePath, album) {
  const m = ensure(filePath);
  if (!m.albums.includes(album)) m.albums.push(album);
}

// ── Album photos ─────────────────────────────────────────────────────────────

const albumDir = path.join(FB_ROOT, 'your_facebook_activity/posts/album');
if (fs.existsSync(albumDir)) {
  let albumCount = 0, photoCount = 0;
  for (const f of fs.readdirSync(albumDir).filter(f => f.endsWith('.json'))) {
    const data = JSON.parse(fs.readFileSync(path.join(albumDir, f), 'utf8'));
    const albumName = fixEncoding(data.name || 'Untitled Album');
    albumCount++;

    for (const photo of data.photos || []) {
      const absPath = path.join(FB_ROOT, photo.uri);
      if (!fs.existsSync(absPath)) continue;

      const m = ensure(absPath);
      if (photo.creation_timestamp) m.timestamp = tsToIso(photo.creation_timestamp);
      if (photo.description) m.description = fixEncoding(photo.description);
      addTag(absPath, 'facebook');
      addTag(absPath, 'posted');
      addAlbum(absPath, 'facebook');
      addAlbum(absPath, `facebook/${albumName}`);
      photoCount++;
    }
  }
  console.log(`Albums: ${albumCount} processed, ${photoCount} photos mapped`);
}

// ── Messenger threads ─────────────────────────────────────────────────────────

const MSG_BASES = [
  path.join(FB_ROOT, 'your_facebook_activity/messages/inbox'),
  path.join(FB_ROOT, 'your_facebook_activity/messages/e2ee_cutover'),
  path.join(FB_ROOT, 'your_facebook_activity/messages/archived_threads'),
];

let threadCount = 0, messengerMedia = 0;

for (const base of MSG_BASES) {
  if (!fs.existsSync(base)) continue;
  for (const thread of fs.readdirSync(base)) {
    const threadPath = path.join(base, thread);
    if (!fs.statSync(threadPath).isDirectory()) continue;

    // Get thread title
    const msgFile = fs.readdirSync(threadPath).find(f => f.startsWith('message'));
    let threadTitle = '';
    if (msgFile) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(threadPath, msgFile), 'utf8'));
        threadTitle = fixEncoding(j.title || '');
        // Fall back to other-participant name if title is empty
        if (!threadTitle) {
          const others = (j.participants || [])
            .map(p => fixEncoding(p.name || ''))
            .filter(n => n && !config.owner.displayNames.includes(n));
          threadTitle = others[0] || thread.replace(/_\d+$/, '').replace(/_/g, ' ');
        }
      } catch {}
    }
    if (!threadTitle) threadTitle = thread.replace(/_\d+$/, '').replace(/_/g, ' ');

    const albumName = `facebook/messenger/${threadTitle}`;

    // Walk all media subdirs
    for (const sub of ['photos', 'videos', 'gifs', 'audio', 'files']) {
      const subPath = path.join(threadPath, sub);
      if (!fs.existsSync(subPath)) continue;
      for (const file of fs.readdirSync(subPath)) {
        const filePath = path.join(subPath, file);
        if (!fs.statSync(filePath).isFile()) continue;
        addTag(filePath, 'facebook');
        addTag(filePath, 'chat');
        addAlbum(filePath, 'facebook');
        addAlbum(filePath, albumName);
        messengerMedia++;
      }
    }
    threadCount++;
  }
}

console.log(`Messenger: ${threadCount} threads, ${messengerMedia} media files mapped`);

// ── Loose messages/photos (not in any thread) ────────────────────────────────

const loosePhotosDir = path.join(FB_ROOT, 'your_facebook_activity/messages/photos');
if (fs.existsSync(loosePhotosDir)) {
  let looseCount = 0;
  for (const file of fs.readdirSync(loosePhotosDir)) {
    const filePath = path.join(loosePhotosDir, file);
    if (!fs.statSync(filePath).isFile()) continue;
    addTag(filePath, 'facebook');
    addTag(filePath, 'chat');
    addAlbum(filePath, 'facebook');
    addAlbum(filePath, 'facebook/messenger');
    looseCount++;
  }
  if (looseCount > 0) console.log(`Loose message photos: ${looseCount} files`);
}

// ── Profile / cover / story photos without album entry ────────────────────────
// These live in posts/media/ but may not appear in any album JSON.
// Tag them as facebook and put in a generic album.

const postsMediaDir = path.join(FB_ROOT, 'your_facebook_activity/posts/media');
const IMAGE_EXTS = new Set(['.jpg','.jpeg','.png','.gif','.webp','.mp4','.mov','.webm']);

if (fs.existsSync(postsMediaDir)) {
  let extra = 0;
  for (const file of walkFiles(postsMediaDir)) {
    const rel = relPath(file);
    if (!IMAGE_EXTS.has(path.extname(file).toLowerCase())) continue;
    if (metadata[rel]) continue; // already handled by album scan
    addTag(file, 'facebook');
    addTag(file, 'posted');
    addAlbum(file, 'facebook');
    extra++;
  }
  if (extra > 0) console.log(`Extra media (not in any album JSON): ${extra} files`);
}

// ── Write output ──────────────────────────────────────────────────────────────

const total = Object.keys(metadata).length;
console.log(`\nTotal files with metadata: ${total}`);

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(metadata, null, 2));
console.log(`Written to ${OUT_PATH}`);
