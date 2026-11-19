#!/usr/bin/env node
// Download the owner's Bluesky repository (the same repo.car as Settings → Account → Export my data) into
// _raw/bluesky/repo.car, so the export needn't be requested by hand. A repository is public: no sign-in or key is
// needed, only the handle (or DID) in soul-dox.config.js under owner.handles.bluesky. Then: node scripts/parse-bluesky.js
//
// Usage: node scripts/fetch-bluesky.js [--dry]

const fs = require('fs');
const path = require('path');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');

const json = async (url) => { const r = await fetch(url, { headers: { Accept: 'application/json' } }); if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`); return r.json(); };

(async () => {
  const who = [].concat((config.owner.handles || {}).bluesky || [])[0];
  if (!who) throw new Error('set owner.handles.bluesky in soul-dox.config.js to your handle (name.bsky.social) or DID');
  // the public directory first, then Bluesky's own server, which still knows a handle the directory can't verify
  let did = who.startsWith('did:') ? who : null;
  for (const host of did ? [] : ['public.api.bsky.app', 'bsky.social']) {
    try { did = (await json(`https://${host}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(who.replace(/^@/, ''))}`)).did; break; } catch { /* try the next */ }
  }
  if (!did) throw new Error(`couldn't find the account "${who}"; give its DID instead (did:plc:…)`);
  // the account's own server holds the repository
  const doc = await json(did.startsWith('did:web:') ? `https://${did.slice(8)}/.well-known/did.json` : `https://plc.directory/${did}`);
  const pds = (doc.service || []).find((s) => s.type === 'AtprotoPersonalDataServer');
  if (!pds) throw new Error(`${did} lists no data server`);
  if (process.argv.includes('--dry')) { console.log(`would download the repository of ${did} from ${new URL(pds.serviceEndpoint).host}`); return; }
  const r = await fetch(`${pds.serviceEndpoint}/xrpc/com.atproto.sync.getRepo?did=${encodeURIComponent(did)}`);
  if (!r.ok) throw new Error(`${new URL(pds.serviceEndpoint).host} answered ${r.status}`);
  const bytes = Buffer.from(await r.arrayBuffer());
  if (bytes.length < 100) throw new Error('the download is too small to be a repository');
  const out = path.join(RAW, 'bluesky', 'repo.car');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // keep the copy it replaces until the new one is in place
  fs.writeFileSync(`${out}.new`, bytes);
  fs.renameSync(`${out}.new`, out);
  console.log(`Bluesky: saved the repository (${(bytes.length / 1048576).toFixed(1)} MB) to _raw/bluesky/repo.car`);
})().catch((e) => { console.error(`Bluesky: ${e.message}`); process.exit(1); });
