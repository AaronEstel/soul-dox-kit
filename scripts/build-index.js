#!/usr/bin/env node
// Build (or refresh) the archive's search index: every passage of the timeline, summaries, dossiers (as they
// read: the file and what the person's tags add, lib/tags.js) and memory docs (lib/archive-chunks.js), plus, with --messages, the full text of messages and posts as source-dump.js
// prints them (lib/message-chunks.js), embedded locally (lib/embed.js). Search it with search-archive.js or the
// MCP server (mcp-archive.js).
//
// The index lives in the data repo's .souldox-index/ (gitignored: it holds the archive's text; a worktree uses
// the main checkout's, like _raw/; SOULDOX_INDEX puts it elsewhere):
//   chunks.jsonl   one passage per line: { id, file, kind, date, title, line, text }
//   vectors.f32    the passages' embeddings, row by row (Float32, `dims` wide)
//   meta.json      model, dims, counts, when it was built
//   cache/         every embedding computed so far, by passage hash, so a rebuild only embeds what changed
//                  and an interrupted build picks up where it stopped
//
// Usage: node scripts/build-index.js [--messages] [--quick] [--no-messages] [--rebuild]
//   --messages     also index messages and posts (bigger: a few minutes to read, longer to embed the first time);
//                  remembered, so later runs include them until --no-messages
//   --quick        re-read only the archive's markdown and keep the message passages from the last build (after a
//                  rollup or dossier pass; run without it after adding a source)
//   --no-messages  drop the message passages
//   --rebuild      ignore the cache and embed everything again

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA, INDEX: DIR } = require('./lib/paths');
const { archiveChunks } = require('./lib/archive-chunks');
const { embed, MODEL, device } = require('./lib/embed');

const CACHE = path.join(DIR, 'cache');
const flag = f => process.argv.includes(f);
const lastMeta = fs.existsSync(path.join(DIR, 'meta.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'meta.json'), 'utf8')) : {};
const withMessages = flag('--messages') || (lastMeta.messages && !flag('--no-messages'));
const BATCH = 32;

const hashOf = text => crypto.createHash('sha1').update(MODEL + '\n' + text).digest('hex');

function loadCache(dims) {
  const map = new Map();
  const hf = path.join(CACHE, 'hashes.txt'), vf = path.join(CACHE, 'vectors.f32');
  if (process.argv.includes('--rebuild') || !fs.existsSync(hf) || !fs.existsSync(vf)) return map;
  const hashes = fs.readFileSync(hf, 'utf8').split('\n').filter(Boolean);
  const buf = fs.readFileSync(vf);
  const vecs = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const n = Math.min(hashes.length, Math.floor(vecs.length / dims));   // a crash mid-append leaves a partial row
  for (let i = 0; i < n; i++) map.set(hashes[i], vecs.subarray(i * dims, (i + 1) * dims));
  return map;
}

(async () => {
  fs.mkdirSync(CACHE, { recursive: true });
  const t0 = Date.now();
  let chunks = archiveChunks(DATA);
  const counts = { archive: chunks.length };
  let kept = [];
  if (withMessages && flag('--quick') && lastMeta.messages && !flag('--rebuild')) {
    // the last build's message passages, with their ids (their vectors are in the cache)
    kept = fs.readFileSync(path.join(DIR, 'chunks.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(c => c.kind === 'message');
    counts.messages = kept.length;
  } else if (withMessages) {
    const { messageChunks } = require('./lib/message-chunks');
    const m = await messageChunks(DATA, (n, of) => process.stdout.write(`\rreading messages: ${n}/${of} years`));
    process.stdout.write('\n');
    counts.messages = m.length;
    chunks = chunks.concat(m);
  }
  console.log(`${chunks.length + kept.length} passages (${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}) in ${((Date.now() - t0) / 1000).toFixed(0)}s`);

  const probe = await embed(['probe']);
  const dims = probe.dims;
  console.log(`model ${MODEL} on ${device()}, ${dims} dimensions`);
  const cache = loadCache(dims);
  for (const c of chunks) c.id = hashOf(c.embed);
  if (kept.some(c => !cache.has(c.id))) throw new Error('the cache is missing some message passages; run without --quick');
  chunks = chunks.concat(kept);
  const todo = [...new Map(chunks.filter(c => !cache.has(c.id)).map(c => [c.id, c])).values()];
  console.log(`${chunks.length - todo.length} already embedded; ${todo.length} to embed`);

  const hf = path.join(CACHE, 'hashes.txt'), vf = path.join(CACHE, 'vectors.f32');
  if (process.argv.includes('--rebuild')) { fs.writeFileSync(hf, ''); fs.writeFileSync(vf, Buffer.alloc(0)); }
  const t1 = Date.now();
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const { vectors } = await embed(batch.map(c => c.embed));
    // append the vectors first: a crash between the two writes leaves a hash list one batch short, never a
    // hash pointing at a missing vector
    fs.appendFileSync(vf, Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength));
    fs.appendFileSync(hf, batch.map(c => c.id).join('\n') + '\n');
    batch.forEach((c, j) => cache.set(c.id, vectors.subarray(j * dims, (j + 1) * dims)));
    const done = Math.min(i + BATCH, todo.length);
    if (done % (BATCH * 20) === 0 || done === todo.length) {
      const rate = done / ((Date.now() - t1) / 1000);
      process.stdout.write(`\rembedded ${done}/${todo.length} (${rate.toFixed(0)}/s, ~${Math.round((todo.length - done) / rate / 60)} min left)   `);
    }
  }
  if (todo.length) process.stdout.write('\n');

  // the index: passages in archive order, vectors in the same order
  const out = Buffer.alloc(chunks.length * dims * 4);
  const view = new Float32Array(out.buffer, out.byteOffset, chunks.length * dims);
  chunks.forEach((c, i) => view.set(cache.get(c.id), i * dims));
  fs.writeFileSync(path.join(DIR, 'vectors.f32'), out);
  fs.writeFileSync(path.join(DIR, 'chunks.jsonl'), chunks.map(({ embed: _, ...c }) => JSON.stringify(c)).join('\n') + '\n');
  fs.writeFileSync(path.join(DIR, 'meta.json'), JSON.stringify({ model: MODEL, dims, count: chunks.length, counts, messages: withMessages, built: new Date().toISOString() }, null, 1));

  // compact the cache when most of it is stale (passages that have since changed)
  if (cache.size > chunks.length * 1.5) {
    const keep = [...new Set(chunks.map(c => c.id))];
    const vb = Buffer.alloc(keep.length * dims * 4);
    const vv = new Float32Array(vb.buffer, vb.byteOffset, keep.length * dims);
    keep.forEach((h, i) => vv.set(cache.get(h), i * dims));
    fs.writeFileSync(vf, vb);
    fs.writeFileSync(hf, keep.join('\n') + '\n');
    console.log(`cache compacted to ${keep.length} entries`);
  }
  console.log(`index: ${chunks.length} passages, ${(out.length / 1048576).toFixed(0)} MB of vectors, in ${((Date.now() - t0) / 1000 / 60).toFixed(1)} min → ${DIR}`);
})().catch(e => { console.error(e); process.exit(1); });
