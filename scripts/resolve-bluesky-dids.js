#!/usr/bin/env node
// Resolve Bluesky DIDs to handles, for the follow lines of the timeline.
// Caches results to _raw/bluesky/did-cache.json so it's safe to re-run.

const fs = require('fs');
const path = require('path');
const https = require('https');
const { DATA, RAW } = require('./lib/paths');

const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const CACHE_FILE = path.join(RAW, 'bluesky/did-cache.json');
const DELAY_MS = 120; // ~8 req/s, comfortably under rate limits

function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'soul-dox-ingest/1.0' } }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (e) { resolve({ status: res.statusCode, body: null }); }
      });
    }).on('error', reject);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function resolveHandle(did) {
  const url = `https://bsky.social/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(did)}`;
  const { status, body } = await get(url);
  if (status === 200 && body?.handle) return body.handle;
  if (status === 400 || status === 404) return null; // deactivated/deleted account
  throw new Error(`HTTP ${status} for ${did}`);
}

// Load cache
const cache = fs.existsSync(CACHE_FILE)
  ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
  : {};

// Collect all unique DIDs from timeline
const DID_RE = /DID: (did:[^\)]+)\)/g;
// (from the days as they read: a follow line is generated from the export unless a day file holds it)
const store = require('./lib/store');
const files = fs.existsSync(TIMELINE_DIR) ? fs.readdirSync(TIMELINE_DIR) : [];
const didSet = new Set();
for (const day of store.days()) for (const m of store.dayText(day).matchAll(DID_RE)) didSet.add(m[1]);

async function main() {
  const toResolve = [...didSet].filter(d => !(d in cache));
  console.log(`Total DIDs: ${didSet.size}, cached: ${didSet.size - toResolve.length}, to fetch: ${toResolve.length}`);

  // Resolve uncached DIDs
  let fetched = 0, failed = 0;
  for (const did of toResolve) {
    try {
      const handle = await resolveHandle(did);
      cache[did] = handle; // null means deleted/deactivated
      fetched++;
      if (fetched % 50 === 0) process.stdout.write(`  ${fetched}/${toResolve.length}\n`);
      else process.stdout.write('.');
    } catch (e) {
      console.error(`\nFailed ${did}: ${e.message}`);
      failed++;
    }
    await sleep(DELAY_MS);
  }
  if (toResolve.length) console.log(`\nFetched: ${fetched}, failed: ${failed}`);

  // Save cache
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
  console.log(`Cache saved (${Object.keys(cache).length} entries)`);

  // The generated follow lines take the handles from the cache the next time a day is read (sources/bluesky.js).
  // Follow lines that stand in a day file are rewritten here.
  let filesUpdated = 0;
  for (const f of files) {
    const filePath = path.join(TIMELINE_DIR, f);
    const original = fs.readFileSync(filePath, 'utf8');
    let updated = original;

    updated = updated.replace(/\*\*Bluesky Follow\*\* \(DID: (did:[^\)]+)\)/g, (_, did) => {
      const handle = cache[did];
      if (handle) return `**Bluesky Follow**: @${handle}`;
      return `**Bluesky Follow** (DID: ${did}, account deleted/deactivated)`;
    });

    if (updated !== original) {
      fs.writeFileSync(filePath, updated);
      filesUpdated++;
    }
  }
  console.log(`Day files updated: ${filesUpdated}`);
}

main().catch(console.error);
