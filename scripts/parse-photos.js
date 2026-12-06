#!/usr/bin/env node
// Save what Immich knows about the owner's own photos and videos, then add the day lines (sources/photos.js).
// Immich's API is async, so this extract step pulls everything into _raw/immich/photos.jsonl and the plugin
// reads that: each asset's time, place (city, not coordinates), caption (the description immich_enrich.py writes,
// already cleaned by immich-redact-captions.js), named people, albums, taste and aesthetic scores.
//
// Left out: AI images (the AI tags, and the external libraries such as /mnt/outputs), media that came from a
// conversation (Source/discord, telegram, messenger-e2ee, twitter, meta, gemini: the message records hold those),
// training sets (Source/LoRA …), hidden assets (live-photo halves) and trashed ones. Photos from old phones and SD
// cards stay. Re-run after uploading, captioning or naming people; it rewrites the file whole.
//
// Usage: node scripts/parse-photos.js [--dry | --check]      (Config via .env: IMMICH_URL, IMMICH_API_KEY)
'use strict';
const fs = require('fs');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

let envDir = DATA;   // .env is gitignored, so a worktree shares the main checkout's, a few folders up
while (!fs.existsSync(path.join(envDir, '.env')) && path.dirname(envDir) !== envDir) envDir = path.dirname(envDir);
for (const line of fs.existsSync(path.join(envDir, '.env')) ? fs.readFileSync(path.join(envDir, '.env'), 'utf8').split('\n') : []) {
  const m = line.match(/^([A-Z_]+)=(.+)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}
const URL = (process.env.IMMICH_URL || '').replace(/\/$/, '');
const H = { 'x-api-key': process.env.IMMICH_API_KEY || '', 'Content-Type': 'application/json' };
const OUT = path.join(RAW, 'immich', 'photos.jsonl');

const AI_TAG = /^(AI|generated-image|generated-video|dalle|Gemini\/generated)$/;
const AI_NAME = /^grok[_-]|^ChatGPT Image|^DALL[·-]?E|^Gemini_Generated|^Flow_|^midjourney/i;   // generated, untagged
const CAMERA_NAME =/^(IMG|VID|PXL|MVIMG|DSC[NF]?|IMAG|MOV|Snapchat|glority_cache_img)[_-]?\d|^\d{8}_\d{6}|^\d{2,3}IMG_|BURST\d/i;
const SKIP_SOURCE =/^Source\/(discord|telegram|messenger-e2ee|twitter|meta|gemini|LoRA\b)/;

async function api(method, p, body) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(URL + p, { method, headers: H, body: body && JSON.stringify(body) });
    if (r.ok) return r.json();
    if (attempt >= 2 || r.status < 500) throw new Error(`${method} ${p}: ${r.status}`);
    await new Promise((res) => setTimeout(res, 2000));
  }
}
async function* search(body) {
  for (let page = 1; page;) {
    const j = await api('POST', '/api/search/metadata', { ...body, page, size: 1000 });
    yield* j.assets.items;
    page = j.assets.nextPage ? +j.assets.nextPage : 0;
  }
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}

async function main() {
  if (!URL || !H['x-api-key']) throw new Error('IMMICH_URL and IMMICH_API_KEY are needed (data repo .env)');
  const t0 = Date.now();
  const tags = await api('GET', '/api/tags');
  // ids carrying a tag we skip or score by, from one search per tag
  const skip = new Set(), score = { taste: new Map(), aesthetic: new Map() }, source = new Map();
  for (const t of tags) {
    const v = t.value, sc = v.match(/^(Taste|Aesthetic)\/([345])$/);
    if (!AI_TAG.test(v) && !SKIP_SOURCE.test(v) && !sc && !/^Source\/old-devices|^Source\/phone-downloads$/.test(v)) continue;
    for await (const a of search({ tagIds: [t.id] })) {
      if (sc) score[sc[1].toLowerCase()].set(a.id, +sc[2]);
      else if (v.startsWith('Source/') && !SKIP_SOURCE.test(v)) source.set(a.id, v.slice(7));
      else skip.add(a.id);
    }
  }
  console.log(`tags: ${skip.size} AI or conversation assets skipped, ${score.taste.size} taste scores (${((Date.now() - t0) / 1000).toFixed(0)} s)`);

  const kept = [];
  for await (const a of search({ withExif: true, withPeople: true, withDeleted: false })) {
    if (a.libraryId || a.isTrashed || a.visibility === 'hidden' || a.visibility === 'locked' || skip.has(a.id) || AI_NAME.test(a.originalFileName || '')) continue;
    const e = a.exifInfo || {};
    kept.push({
      id: a.id, type: a.type === 'VIDEO' ? 'video' : 'photo', time: Date.parse(a.fileCreatedAt), local: (a.localDateTime || '').slice(0, 16),
      ...(e.timeZone ? { zone: e.timeZone } : {}),   // the zone the camera gave, when it gave one (sources/photos.js)
      name: a.originalFileName, screenshot: /screenshot|screen_?shot|scrnli/i.test(a.originalFileName || ''),
      // taken with a camera, by the EXIF make or a camera app's file name; the rest were saved or received
      camera: Boolean(e.make) || CAMERA_NAME.test(a.originalFileName || ''),
      caption: (e.description || '').trim(), people: (a.people || []).filter((p) => p.name && !p.isHidden).map((p) => p.name),
      place: [e.city, e.state, e.country].filter(Boolean).join(', '), device: [e.make, e.model].filter(Boolean).join(' '),
      favorite: Boolean(a.isFavorite), archived: a.visibility === 'archive', duration: a.type === 'VIDEO' ? a.duration : null,
      taste: score.taste.get(a.id) || null, aesthetic: score.aesthetic.get(a.id) || null, source: source.get(a.id) || null, albums: [],
    });
  }
  console.log(`${kept.length} photos and videos kept (${((Date.now() - t0) / 1000).toFixed(0)} s)`);

  const byId = new Map(kept.map((k) => [k.id, k]));
  const albums = await api('GET', '/api/albums');
  // an album's assets come from a search (GET /api/albums/:id no longer lists them)
  await pool(albums, 6, async (al) => {
    for await (const a of search({ albumIds: [al.id] })) byId.get(a.id)?.albums.push(al.albumName);
  });
  console.log(`${albums.length} albums read (${((Date.now() - t0) / 1000).toFixed(0)} s)`);

  kept.sort((x, y) => x.time - y.time || x.id.localeCompare(y.id));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT + '.tmp', kept.map((k) => JSON.stringify(k)).join('\n') + '\n');
  fs.renameSync(OUT + '.tmp', OUT);
  const captioned = kept.filter((k) => k.caption).length;
  console.log(`saved ${kept.length} (${captioned} captioned) to ${OUT}`);
  require('./run-source').run('photos', { dry: process.argv.includes('--dry'), check: process.argv.includes('--check') });
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
