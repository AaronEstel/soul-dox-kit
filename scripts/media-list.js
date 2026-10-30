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
//        node scripts/media-list.js --json               print the list, one JSON object per line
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

const items = media((id) => !ONLY || ONLY.has(id)).filter((m) => fs.existsSync(m.path));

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

if (args.includes('--json')) {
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
    r.n++; if (m.transcript) r.transcribed++; if (m.caption) r.captioned++;
  }
  console.log('source          type             files  transcribed  captioned');
  for (const [k, r] of [...rows].sort()) {
    const [source, type] = k.split('\t');
    const t = SPEECH.test(type) ? String(r.transcribed) : '-', c = IMAGE.test(type) ? String(r.captioned) : '-';
    console.log(`${source.padEnd(16)}${type.padEnd(17)}${String(r.n).padStart(5)}  ${t.padStart(11)}  ${c.padStart(9)}`);
  }
  if (!items.length) console.log('(no plugin has attachments in _raw/ yet)');
}
