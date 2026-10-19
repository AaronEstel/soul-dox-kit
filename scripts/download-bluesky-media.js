#!/usr/bin/env node
// Extract image/video CIDs from _raw/bluesky/repo.car, download blobs from
// the Bluesky PDS, and save to _raw/bluesky/media/.
// Also outputs meta/upload-metadata-bluesky.json for immich-apply-metadata.js.
//
// Usage: node scripts/download-bluesky-media.js [--dry-run]

const fs = require('fs');
const path = require('path');
const https = require('https');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const CAR_FILE = path.join(ROOT, '_raw/bluesky/repo.car');
const MEDIA_DIR = path.join(ROOT, '_raw/bluesky/media');
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-bluesky.json');

const DRY_RUN = process.argv.includes('--dry-run');

function fetch(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'soul-dox-ingest/1.0' } }, res => {
      if (res.statusCode === 302 || res.statusCode === 301) {
        return fetch(res.headers.location).then(resolve).catch(reject);
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), contentType: res.headers['content-type'] || '' }));
    }).on('error', reject);
  });
}

function cidToString(ref) {
  // ref.value is a Buffer containing the raw CID bytes (CIDv1)
  // We need to base32 encode it for the URL. The @ipld/car CID object has .toString()
  // but we get the raw Buffer from cbor-x. Use the CID object from the block iterator instead.
  return null; // handled via block iterator CID map below
}

function mimeToExt(mime) {
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  if (mime.includes('png')) return '.png';
  if (mime.includes('gif')) return '.gif';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('mp4')) return '.mp4';
  if (mime.includes('video')) return '.mp4';
  return '.bin';
}

async function main() {
  if (DRY_RUN) console.log('[DRY RUN]\n');

  const { CarBlockIterator } = await import('@ipld/car');
  const { decode } = require('cbor-x');

  const bytes = fs.readFileSync(CAR_FILE);
  const iter = await CarBlockIterator.fromBytes(bytes);

  // First pass: collect all CIDs and decode records
  let did = null;
  const imageRefs = []; // { cidStr, mimeType, postText, createdAt, alt }

  for await (const block of iter) {
    try {
      const rec = decode(block.bytes);
      if (!did && rec.did) { did = rec.did; continue; }

      const type = rec['$type'];
      if (type !== 'app.bsky.feed.post') continue;
      if (!rec.embed) continue;

      const embedType = rec.embed['$type'] || '';
      if (!embedType.includes('image')) continue;

      const postText = (rec.text || '').replace(/\s+/g, ' ').trim();
      const createdAt = rec.createdAt || null;

      for (const img of (rec.embed.images || [])) {
        const blobRef = img.image;
        if (!blobRef?.ref?.value) continue;
        // Convert raw CID bytes to base32 string using CID library
        // CBOR tag 42 encodes CIDs with a leading 0x00 multibase prefix — strip it
        const raw = Buffer.from(blobRef.ref.value.data || blobRef.ref.value);
        const cidBytes = raw[0] === 0 ? raw.slice(1) : raw;
        imageRefs.push({
          cidBytes,
          mimeType: blobRef.mimeType || 'image/jpeg',
          postText,
          createdAt,
          alt: img.alt || '',
        });
      }
    } catch { /* MST nodes, skip */ }
  }

  if (!did) { console.error('Could not find DID in CAR file'); process.exit(1); }
  console.log(`DID: ${did}`);
  console.log(`Found ${imageRefs.length} image references\n`);

  if (DRY_RUN) {
    imageRefs.forEach(r => console.log(`  ${r.createdAt} — "${r.postText.slice(0, 60)}" (${r.mimeType})`));
    return;
  }

  fs.mkdirSync(MEDIA_DIR, { recursive: true });

  // Build CID strings: fetch a lookup by downloading each blob using the raw CID bytes
  // The CID bytes from cbor-x come as a raw Buffer. We need to base58btc/base32 encode
  // them to use in the API URL. Use the multiformats library via @ipld/car's dependency.
  let CID;
  try {
    const mf = await import('multiformats/cid');
    CID = mf.CID;
  } catch {
    console.error('multiformats not available — install it or run: npm install multiformats');
    process.exit(1);
  }

  const metadata = {};
  let downloaded = 0, skipped = 0, failed = 0;

  for (const ref of imageRefs) {
    const cid = CID.decode(ref.cidBytes);
    const cidStr = cid.toString();
    const ext = mimeToExt(ref.mimeType);

    // Use ISO timestamp prefix for filename to keep them sortable
    const datePrefix = ref.createdAt ? ref.createdAt.slice(0, 19).replace(/[T:]/g, '-') : 'unknown';
    const filename = `${datePrefix}-${cidStr.slice(-12)}${ext}`;
    const filePath = path.join(MEDIA_DIR, filename);
    const relKey = filePath.slice(ROOT.length + 1).split(path.sep).join('/');

    if (fs.existsSync(filePath)) {
      console.log(`  skip (exists): ${filename}`);
      skipped++;
    } else {
      const url = `https://bsky.social/xrpc/com.atproto.sync.getBlob?did=${did}&cid=${cidStr}`;
      try {
        const { status, body } = await fetch(url);
        if (status === 200) {
          fs.writeFileSync(filePath, body);
          console.log(`  ${filename} (${(body.length / 1024).toFixed(0)}KB)`);
          downloaded++;
        } else {
          console.error(`  FAIL ${status}: ${filename}`);
          failed++;
          continue;
        }
      } catch (e) {
        console.error(`  ERROR: ${filename}: ${e.message}`);
        failed++;
        continue;
      }
    }

    metadata[relKey] = {
      timestamp: ref.createdAt || undefined,
      description: ref.postText || undefined,
      tags: ['bluesky', 'posted'],
      albums: ['bluesky', 'bluesky/posts'],
    };
  }

  console.log(`\nDownloaded: ${downloaded}, skipped: ${skipped}, failed: ${failed}`);

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(metadata, null, 2));
  console.log(`Metadata written to ${OUT_PATH}`);
  console.log(`\nNext step: node scripts/immich-upload.js _raw/bluesky/media --metadata=meta/upload-metadata-bluesky.json`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
