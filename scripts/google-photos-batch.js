#!/usr/bin/env node
// Batch pipeline for Google Photos Takeout zips.
// Run AFTER the first zip's upload has completed.
//
// For zip 001 (already uploaded): applies metadata + deletes extracted folder.
// For zips 002–006: extract → build metadata → upload → apply metadata → delete.
//
// Usage:
//   node scripts/google-photos-batch.js [--start=N] [--only=N] [--dry-run]
//
// Options:
//   --start=N    Start from zip part number (default: 1, which applies zip 001 metadata first)
//   --only=N     Process exactly one zip part (e.g. --only=5) then exit. Good for
//                doing one zip at a time with a manual Immich dedupe step in between.
//   --dry-run    Print steps without executing them

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { DATA } = require('./lib/paths');

const envFile = path.join(DATA, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m) process.env[m[1]] = m[2].trim();
  }
}
const IMMICH_URL = (process.env.IMMICH_URL || '').replace(/\/$/, '');
const API_KEY = process.env.IMMICH_API_KEY || '';

const DISK_LIMIT = 5 * 1024 * 1024 * 1024; // 5 GB

function formatBytes(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${(bytes / 1e6).toFixed(0)} MB`;
}

function checkDiskSpace() {
  return new Promise((resolve) => {
    const lib = IMMICH_URL.startsWith('https') ? https : http;
    const req = lib.request(`${IMMICH_URL}/api/server/storage`, {
      method: 'GET',
      headers: { 'x-api-key': API_KEY, 'Accept': 'application/json' }
    }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => {
        try {
          const info = JSON.parse(d);
          resolve(typeof info.diskAvailableRaw === 'number' ? info.diskAvailableRaw : null);
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

function emptyTrash() {
  return new Promise((resolve) => {
    const lib = IMMICH_URL.startsWith('https') ? https : http;
    const req = lib.request(`${IMMICH_URL}/api/trash/empty`, {
      method: 'POST',
      headers: { 'x-api-key': API_KEY, 'Content-Length': 0 }
    }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => {
        if (res.statusCode === 200 || res.statusCode === 204) console.log('  Trash emptied.');
        else console.log(`  Trash empty returned HTTP ${res.statusCode}: ${d.slice(0,80)}`);
        resolve();
      });
    });
    req.on('error', e => { console.log(`  Trash empty failed: ${e.message}`); resolve(); });
    req.end();
  });
}

const ROOT = DATA;
const SCRIPTS = __dirname;
const EXTRACTED_ROOT = path.join(ROOT, '_raw/google/extracted');
const PHOTOS_DIR = path.join(EXTRACTED_ROOT, 'Takeout/Google Photos');
const METADATA_FILE = path.join(ROOT, 'meta/upload-metadata-google.json');
const APPLY_METADATA_FILE = path.join(ROOT, 'meta/upload-metadata-google.json');

const ZIP_DIR = path.join(ROOT, '_raw/google');
const ZIP_PREFIX = 'takeout-20260521T081538Z-11-';
const ZIP_PARTS = ['001', '002', '003', '004', '005', '006'];

const flags = process.argv.slice(2);
const DRY_RUN = flags.includes('--dry-run');
const startFlag = flags.find(f => f.startsWith('--start='));
const START_PART = startFlag ? parseInt(startFlag.split('=')[1]) : 1;
const onlyFlag = flags.find(f => f.startsWith('--only='));
const ONLY_PART = onlyFlag ? parseInt(onlyFlag.split('=')[1]) : null;

function run(label, cmd) {
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`▶ ${label}`);
  console.log(`  ${cmd.trim().split('\n')[0]}...`);
  if (DRY_RUN) { console.log('  [DRY RUN — skipped]'); return; }
  execSync(cmd, { stdio: 'inherit', cwd: ROOT });
}

function deletePhotosDir() {
  if (DRY_RUN) { console.log(`  [DRY RUN] Would delete: ${PHOTOS_DIR}`); return; }
  if (!fs.existsSync(PHOTOS_DIR)) { console.log('  Photos dir already gone, skipping'); return; }
  console.log(`  Deleting ${PHOTOS_DIR}...`);
  fs.rmSync(PHOTOS_DIR, { recursive: true, force: true });
  console.log('  Deleted.');
}

async function main() {
  if (DRY_RUN) console.log('[DRY RUN] No changes will be made.\n');

  for (const part of ZIP_PARTS) {
    const partNum = parseInt(part, 10);
    if (partNum < START_PART) {
      console.log(`Skipping part ${part} (before --start=${START_PART})`);
      continue;
    }
    if (ONLY_PART !== null && partNum !== ONLY_PART) {
      if (partNum > ONLY_PART) break;
      console.log(`Skipping part ${part} (--only=${ONLY_PART})`);
      continue;
    }

    const zipPath = path.join(ZIP_DIR, `${ZIP_PREFIX}${part}.zip`);
    if (!fs.existsSync(zipPath)) {
      console.log(`\nZip not found, skipping: ${zipPath}`);
      continue;
    }

    console.log(`\n${'═'.repeat(60)}`);
    console.log(`PART ${part} (${path.basename(zipPath)})`);
    console.log(`${'═'.repeat(60)}`);

    // Empty trash first so disk space is reclaimed from any prior dedupe pass
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`▶ Empty Immich trash (reclaim space from deduped assets)`);
    if (!DRY_RUN) await emptyTrash(); else console.log('  [DRY RUN — skipped]');

    if (partNum === 1) {
      // Zip 001 was already uploaded — just apply metadata and clean up
      console.log('Zip 001 already uploaded. Applying metadata and cleaning up.');
    } else {
      // Extract
      run(
        `Extract zip ${part}`,
        `node "${path.join(SCRIPTS, 'extract-google-photos.js')}" "--zip=${zipPath}"`
      );

      // Build metadata (merges with existing output file)
      run(
        `Build metadata for zip ${part}`,
        `node "${path.join(SCRIPTS, 'build-google-photos-metadata.js')}"`
      );

      // Check disk space before upload
      console.log(`\n${'─'.repeat(60)}`);
      console.log(`▶ Check Immich disk space`);
      if (!DRY_RUN) {
        const avail = await checkDiskSpace();
        if (avail !== null) {
          console.log(`  Available: ${formatBytes(avail)}`);
          if (avail < DISK_LIMIT) {
            console.log(`  Disk space too low (< 5 GB). Free space then re-run --only=${partNum}.`);
            process.exit(2);
          }
        } else {
          console.log('  Could not read disk space — proceeding anyway.');
        }
      } else {
        console.log('  [DRY RUN — skipped]');
      }

      // Upload
      run(
        `Upload zip ${part} to Immich`,
        `node "${path.join(SCRIPTS, 'immich-upload.js')}" "${PHOTOS_DIR}" "--metadata=${METADATA_FILE}" "--concurrency=8"`
      );
    }

    // Apply metadata (tags, albums, GPS) to newly uploaded assets
    run(
      `Apply metadata for zip ${part}`,
      `node "${path.join(SCRIPTS, 'immich-apply-metadata.js')}" "--metadata=${APPLY_METADATA_FILE}"`
    );

    // Delete extracted Google Photos folder to reclaim disk space
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`▶ Delete extracted Google Photos (free disk space)`);
    deletePhotosDir();
  }

  console.log(`\n${'═'.repeat(60)}`);
  if (ONLY_PART !== null) {
    const next = ONLY_PART + 1;
    const nextPart = String(next).padStart(3, '0');
    const nextZip = path.join(ZIP_DIR, `${ZIP_PREFIX}${nextPart}.zip`);
    if (fs.existsSync(nextZip)) {
      console.log(`Part ${ONLY_PART} complete.`);
      console.log(`\nNext: go to Immich UI and click "dedupe all", then run:`);
      console.log(`  node scripts/google-photos-batch.js --only=${next}`);
    } else {
      console.log('All parts complete.');
    }
  } else {
    console.log('All parts complete.');
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
