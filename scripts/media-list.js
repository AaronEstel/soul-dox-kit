#!/usr/bin/env node
// The photos, videos and voice notes that source plugins found (their records' attachments; docs/plugins.md),
// with what each record knows about them: when, which conversation, who sent it. One list feeds transcription,
// Immich and captioning, so a new plugin's media goes through all three with nothing else to write.
//
// Usage: node scripts/media-list.js                      counts per source and type: transcribed, captioned, pending
//        node scripts/media-list.js --transcribe [--model medium]
//                                                        transcribe the voice notes and videos that have no transcript
//        node scripts/media-list.js --immich <file.json> write an --metadata file for immich-upload.js: the record's
//                                                        time, an album per conversation, tags for source and sender
//        node scripts/media-list.js --documents          read the documents sent as attachments (PDF, Word, text) and
//                                                        write each one's text to "<file>.doc.txt" for the readers to show
//        node scripts/media-list.js --json               print the list, one JSON object per line
//        node scripts/media-list.js --captions-from-immich
//                                                        write "<file>.caption.txt" beside each image that has no caption
//                                                        file but has a description in Immich (captions made there,
//                                                        or by caption-images.js on another machine); [--dry] counts
//        --only=telegram,steam                           any of these, for some plugins only
//
// Then: node scripts/immich-upload.js <_raw folder> --metadata=<file.json> --metadata-only, and caption-images.js,
// which writes "<file>.caption.txt" beside each image for the readers to show.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { media, scrub, withPluginFlags } = require('./lib/plugins');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');
withPluginFlags();

const args = process.argv.slice(2);
const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const onlyArg = args.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;

const SPEECH = /^(voice|audio|video|video_message)$/;   // what transcribe-audio.py reads
const IMAGE = /^(photo|image)$/;                        // what caption-images.js reads

const items = media((id) => !ONLY || ONLY.has(id)).filter((m) => fs.existsSync(m.path)).map((m) => (m.document ? { ...m, type: 'document' } : m));

// How many images in each month's conversations have a caption, kept for the staleness check (lib/store.js
// tallyByMonth, lib/rollup-rules.js): a summary written before its month's pictures were captioned is stale.
function saveCaptionTally() {
  if (ONLY) return;                                     // a partial list would lose the other plugins' counts
  const seen = new Set(), by = {};
  for (const m of items) {
    if (!IMAGE.test(m.type) || seen.has(m.path) || !fs.existsSync(`${m.path}.caption.txt`)) continue;
    seen.add(m.path);
    const month = m.day.slice(0, 7);
    by[month] = (by[month] || 0) + 1;
  }
  const { CAPTIONS_FILE } = require('./lib/store');
  fs.writeFileSync(CAPTIONS_FILE, `${JSON.stringify(Object.fromEntries(Object.entries(by).sort()))}\n`);
}

// One name per person for the From/ tags, whatever each platform called them: the owner's (any of their names or
// handles) is their first display name; anyone in meta/aliases.json (by a handle or the canonical name) gets the
// title of their dossier. Plugins name senders differently (Discord "Sam", Messenger "Sam Lee"), and Immich
// would otherwise keep them as two tags.
function senders() {
  const own = config.owner || {};
  const handles = Object.values(own.handles || {}).flat();
  const me = new Set([own.name, ...(own.displayNames || []), ...handles].filter(Boolean).map((n) => n.toLowerCase()));
  const myName = (own.displayNames || [])[0] || own.name;
  const who = new Map();
  try {
    for (const [slug, e] of Object.entries(JSON.parse(fs.readFileSync(path.join(DATA, 'meta', 'aliases.json'), 'utf8')))) {
      const file = path.join(DATA, e.dossier || `people/${slug}.md`);
      const title = fs.existsSync(file) ? (fs.readFileSync(file, 'utf8').match(/^# (.+)$/m) || [])[1] : null;
      const name = (title || e.canonical || slug).trim();
      for (const n of [e.canonical, ...(e.aliases || []).map((a) => a.name)]) if (n && !who.has(n.toLowerCase())) who.set(n.toLowerCase(), name);
    }
  } catch { /* no aliases yet */ }
  return (author) => {
    const k = String(author).trim().replace(/^@/, '').toLowerCase();
    return me.has(k) ? myName : who.get(k) || who.get(`@${k}`) || author;
  };
}

if (args.includes('--documents')) {
  const { readDocument } = require('./lib/documents');
  const seen = new Set();
  let wrote = 0, empty = 0, had = 0;
  for (const m of items) {
    if (m.type !== 'document' || seen.has(m.path)) continue;
    seen.add(m.path);
    if (m.read) { had++; continue; }
    let text = '';
    try { text = (readDocument(m.path).text || '').trim(); } catch { /* unreadable: counted as empty */ }
    if (!text) { empty++; continue; }                     // a scan with no text layer, or a format not read
    fs.writeFileSync(`${m.path}.doc.txt`, `${text}\n`);
    wrote++;
  }
  console.log(`${seen.size} documents sent as attachments: ${wrote} read now, ${had} already read, ${empty} with no text to read`);
} else if (args.includes('--json')) {
  for (const m of items) console.log(JSON.stringify(m));
} else if (args.includes('--transcribe')) {
  const todo = [...new Set(items.filter((m) => SPEECH.test(m.type) && !m.tried).map((m) => m.path))];
  if (!todo.length) { console.log('Every voice note and video already has a transcript (or was tried).'); process.exit(0); }
  const list = path.join(os.tmpdir(), `souldox-media-${process.pid}.txt`);
  fs.writeFileSync(list, `${todo.join('\n')}\n`);
  console.log(`${todo.length} voice notes and videos to transcribe`);
  const r = spawnSync(process.env.PYTHON || 'python', [path.join(__dirname, 'transcribe-audio.py'), '--list', list, '--model', val('--model') || 'medium'], { stdio: 'inherit' });
  fs.rmSync(list, { force: true });
  process.exit(r.status || 0);
} else if (args.includes('--captions-from-immich')) {
  // Captions made in Immich (its own captioning run, or caption-images.js run where these files weren't) are
  // asset descriptions there; the readers only know "<file>.caption.txt". This copies one to the other.
  const env = path.join(DATA, '.env');
  if (fs.existsSync(env)) for (const line of fs.readFileSync(env, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0 && !process.env[line.slice(0, eq).trim()]) process.env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^"|"$/g, '');
  }
  const url = (process.env.IMMICH_URL || '').replace(/\/$/, ''), key = process.env.IMMICH_API_KEY || '';
  if (!url || !key) { console.error('Missing IMMICH_URL or IMMICH_API_KEY in .env'); process.exit(1); }
  let assets = {};
  try { assets = JSON.parse(fs.readFileSync(path.join(DATA, 'meta', 'immich-map.json'), 'utf8')).assets || {}; } catch { /* nothing uploaded */ }
  const seen = new Set();
  const todo = items.filter((m) => IMAGE.test(m.type) && !m.caption && assets[m.rel] && !seen.has(m.path) && seen.add(m.path));
  const images = new Set(items.filter((m) => IMAGE.test(m.type)).map((m) => m.path)).size;
  console.log(`${images} images; ${todo.length} without a caption file are in Immich`);
  if (args.includes('--dry')) process.exit(0);
  if (!todo.length) { saveCaptionTally(); process.exit(0); }
  (async () => {
    let wrote = 0, empty = 0, failed = 0, next = 0;
    const one = async () => {
      while (next < todo.length) {
        const m = todo[next++];
        try {
          const r = await fetch(`${url}/api/assets/${assets[m.rel]}`, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(20000) });
          if (!r.ok) { failed++; continue; }
          const text = (((await r.json()).exifInfo || {}).description || '').replace(/\s+/g, ' ').trim();
          if (!text) { empty++; continue; }
          fs.writeFileSync(`${m.path}.caption.txt`, `${text}\n`);
          wrote++;
        } catch { failed++; }
        if ((wrote + empty + failed) % 1000 === 0) process.stdout.write(`\r${wrote + empty + failed}/${todo.length}`);
      }
    };
    await Promise.all(Array.from({ length: 12 }, one));
    console.log(`\rwrote ${wrote} captions; ${empty} have no description in Immich; ${failed} could not be read`);
    saveCaptionTally();
  })();
} else if (val('--immich')) {
  const sender = senders();
  const out = {};
  for (const m of items) {
    if (!(IMAGE.test(m.type) || /^video/.test(m.type))) continue;
    out[m.rel] = {
      timestamp: new Date(m.ms).toISOString(),
      albums: m.thread ? [scrub(m.thread)] : [],
      tags: [`Source/${m.source}`, ...(m.author ? [`From/${scrub(sender(m.author))}`] : [])],
    };
  }
  fs.writeFileSync(val('--immich'), `${JSON.stringify(out, null, 1)}\n`);
  console.log(`${Object.keys(out).length} photos and videos → ${val('--immich')}`);
} else {
  const rows = new Map();
  for (const m of items) {
    const k = `${m.source}\t${m.type}`;
    const r = rows.get(k) || rows.set(k, { n: 0, transcribed: 0, captioned: 0 }).get(k);
    r.n++; if (m.transcript) r.transcribed++; if (m.caption) r.captioned++; if (m.read) r.captioned++;
  }
  console.log('source          type             files  transcribed  captioned (documents: read)');
  for (const [k, r] of [...rows].sort()) {
    const [source, type] = k.split('\t');
    const t = SPEECH.test(type) ? String(r.transcribed) : '-', c = IMAGE.test(type) || type === 'document' ? String(r.captioned) : '-';
    console.log(`${source.padEnd(16)}${type.padEnd(17)}${String(r.n).padStart(5)}  ${t.padStart(11)}  ${c.padStart(9)}`);
  }
  if (!items.length) console.log('(no plugin has attachments in _raw/ yet)');
  saveCaptionTally();
}
