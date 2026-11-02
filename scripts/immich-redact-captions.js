#!/usr/bin/env node
// Apply the archive's former-name and identifier rules to Immich descriptions, and to the caption and tags in each
// asset's "souldox" record (immich_enrich.py). Captions transcribe the text in screenshots (a cheque, a texted access
// code, a benefits page), so run this after a caption pass. Idempotent. Prints asset ids and counts only, never the
// text it changes.
//
// Usage: node scripts/immich-redact-captions.js [--dry-run] [--ids-file=ids.txt | --days=N]
//   --ids-file   only these assets (one id per line), e.g. the list a caption run used; default is the whole library
//   --days       only assets changed in the last N days (for a nightly run after the caption cron)
//
// Config via .env: IMMICH_URL, IMMICH_API_KEY

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');
const { redactDeadnames } = require('./redact-deadname');
const { maskPII } = require('./lib/pii');

// .env is gitignored, so a worktree of the data repo shares the main checkout's, a few folders up
let envFile = DATA;
while (!fs.existsSync(path.join(envFile, '.env')) && path.dirname(envFile) !== envFile) envFile = path.dirname(envFile);
for (const line of fs.existsSync(path.join(envFile, '.env')) ? fs.readFileSync(path.join(envFile, '.env'), 'utf8').split('\n') : []) {
  const m = line.match(/^([A-Z_]+)=(.+)$/);
  if (m) process.env[m[1]] = m[2].trim();
}
const URL = (process.env.IMMICH_URL || '').replace(/\/$/, '');
const H = { 'x-api-key': process.env.IMMICH_API_KEY || '', 'Content-Type': 'application/json' };
const DRY = process.argv.includes('--dry-run');
const idsArg = (process.argv.find((a) => a.startsWith('--ids-file=')) || '').slice(11);
const days = +(process.argv.find((a) => a.startsWith('--days=')) || '').slice(7);

async function api(method, p, body) {
  const r = await fetch(URL + p, { method, headers: H, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status}`);
  return r.json();
}

// Every asset with a description, a page at a time; or just the listed ids.
async function* described() {
  if (idsArg) {
    for (const id of fs.readFileSync(idsArg, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)) {
      const a = await api('GET', `/api/assets/${id}`);
      yield a;
    }
    return;
  }
  const since = days ? { updatedAfter: new Date(Date.now() - days * 864e5).toISOString() } : {};
  for (let page = 1; page;) {
    const j = await api('POST', '/api/search/metadata', { withExif: true, page, size: 1000, ...since });
    for (const a of j.assets.items) yield a;
    page = j.assets.nextPage ? +j.assets.nextPage : 0;
  }
}

(async () => {
  if (!URL || !H['x-api-key']) throw new Error('IMMICH_URL and IMMICH_API_KEY are needed in .env');
  let seen = 0, changed = 0, records = 0, recChanged = 0;
  for await (const a of described()) {
    const desc = (a.exifInfo || {}).description || '';
    if (!desc) continue;
    seen++;
    // Stable Diffusion settings ("Steps: 30, ..., Seed: 1234567890") hold no identifiers, but the seed reads as a phone number
    const sdParams = /\bSteps: \d+[\s\S]*\bSeed: \d+/.test(desc);
    const fix = (s) => (sdParams ? redactDeadnames(s) : maskPII(redactDeadnames(s)));
    const fixed = fix(desc);
    if (fixed !== desc) {
      changed++;
      console.log(`${DRY ? 'would fix' : 'fixed'} ${a.id}`);
      if (!DRY) await api('PUT', `/api/assets/${a.id}`, { description: fixed });
    }
    // the souldox record keeps its own copy of the caption, and the caption tags can quote the image too
    if (!a.hasMetadata) continue;
    const rec = ((await api('GET', `/api/assets/${a.id}/metadata`)) || []).find((m) => m.key === 'souldox')?.value;
    if (!rec || !(rec.caption || rec.tags)) continue;
    records++;
    const next = { ...rec };
    if (rec.caption) next.caption = fix(rec.caption);
    if (Array.isArray(rec.tags)) next.tags = rec.tags.map((t) => (typeof t === 'string' ? fix(t) : t));
    if (JSON.stringify(next) === JSON.stringify(rec)) continue;
    recChanged++;
    console.log(`${DRY ? 'would fix record' : 'fixed record'} ${a.id}`);
    if (!DRY) await api('PUT', '/api/assets/metadata', { items: [{ assetId: a.id, key: 'souldox', value: next }] });
  }
  console.log(`${seen} descriptions, ${changed} ${DRY ? 'to fix' : 'fixed'}; ${records} caption records, ${recChanged} ${DRY ? 'to fix' : 'fixed'}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
