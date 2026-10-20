#!/usr/bin/env node
// Bluesky: the account's repository export (Settings → Account → Export my data) as _raw/bluesky/repo.car. Its
// records are CBOR blocks read with an async decoder, so this decodes them once into _raw/bluesky/records.json
// (posts, reposts, likes and follows, with their times) and then writes the day lines with sources/bluesky.js.
// Rescans only when the CAR is newer than the saved records (--rescan forces).
//
// Usage: node scripts/parse-bluesky.js [--rescan] [--dry|--check]

const fs = require('fs');
const path = require('path');
const { RAW } = require('./lib/paths');

const CAR = path.join(RAW, 'bluesky', 'repo.car');
const OUT = path.join(RAW, 'bluesky', 'records.json');
const KEEP = new Set(['app.bsky.feed.post', 'app.bsky.feed.repost', 'app.bsky.feed.like', 'app.bsky.graph.follow']);

async function scan() {
  const { CarBlockIterator } = await import('@ipld/car');
  const { decode } = require('cbor-x');
  const out = [];
  for await (const block of await CarBlockIterator.fromBytes(fs.readFileSync(CAR))) {
    let rec;
    try { rec = decode(block.bytes); } catch { continue; }   // tree nodes, not records
    if (!rec || !KEEP.has(rec.$type) || !rec.createdAt) continue;
    out.push({ type: rec.$type, createdAt: rec.createdAt, text: rec.text || undefined, reply: rec.reply ? true : undefined,
      subject: typeof rec.subject === 'string' ? rec.subject : rec.subject?.uri || undefined });
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`Bluesky: saved ${out.length} records to _raw/bluesky/records.json`);
}

(async () => {
  if (!fs.existsSync(CAR)) { console.log(`no Bluesky export at ${CAR}`); return; }
  const stale = !fs.existsSync(OUT) || fs.statSync(OUT).mtimeMs < fs.statSync(CAR).mtimeMs;
  if (stale || process.argv.includes('--rescan')) await scan();
  require('./run-source').run('bluesky', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
})().catch((e) => { console.error(e); process.exit(1); });
