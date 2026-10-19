// Searches the index build-index.js writes: meaning (embedding similarity) and keywords (BM25) ranked
// separately, then merged by reciprocal rank fusion, so a question finds passages that say the same thing in other
// words and a name or rare word still finds every passage that contains it. "Quoted phrases" match as phrases.

const fs = require('fs');
const path = require('path');
const { embed, MODEL } = require('./embed');
const { INDEX } = require('./paths');

const STOP = new Set(('a an and are as at be been but by did do does for from had has have he her his how i if in into is it its ' +
  'me my of on or our she so than that the their them then there these they this to too was we were what when where which who ' +
  'why will with you your about any all can could would should just also more most some such only own same very after before').split(' '));

function openIndex(dir = INDEX) {
  const metaFile = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaFile)) throw new Error(`no search index in ${dir}; build it with: node scripts/build-index.js`);
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  if (meta.model !== MODEL) throw new Error(`the index was built with ${meta.model} but the embedder is ${MODEL}; rebuild it`);
  const chunks = fs.readFileSync(path.join(dir, 'chunks.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const buf = fs.readFileSync(path.join(dir, 'vectors.f32'));
  const vectors = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  if (vectors.length !== chunks.length * meta.dims) throw new Error('index files disagree; rebuild it');

  // keyword side: all passages as one lowercase string, so each query term is one regex pass
  const starts = new Int32Array(chunks.length + 1);
  const parts = [];
  let pos = 0;
  const lens = new Float32Array(chunks.length);
  let total = 0;
  chunks.forEach((c, i) => {
    const t = `${c.title}\n${c.text}`.toLowerCase();
    starts[i] = pos;
    parts.push(t, '\u0000');
    pos += t.length + 1;
    lens[i] = (t.match(/[a-z0-9]+/g) || []).length || 1;
    total += lens[i];
  });
  starts[chunks.length] = pos;
  return { dir, meta, chunks, vectors, dims: meta.dims, haystack: parts.join(''), starts, lens, avgLen: total / chunks.length };
}

// The chunk whose span holds character offset p
function docAt(ix, p) {
  let lo = 0, hi = ix.chunks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ix.starts[mid] <= p) lo = mid; else hi = mid - 1;
  }
  return lo;
}

const WORD = /[a-z0-9]+(?:&[a-z0-9]+)*/g;   // keeps "d&d" and "r&b" whole
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function queryTerms(q) {
  const terms = [];
  const rest = q.replace(/"([^"]+)"/g, (_, p) => {
    const words = p.toLowerCase().match(WORD);
    if (words) terms.push(words.map(escape).join('[^a-z0-9]+'));
    return ' ';
  });
  for (const w of new Set(rest.toLowerCase().replace(/'s\b/g, '').match(WORD) || [])) {
    if (STOP.has(w) || (w.length < 2 && !/\d/.test(w))) continue;
    terms.push(escape(w) + '(?:s|es|ed|ing)?');   // light stemming: talk ~ talks, talked, talking
  }
  return terms;
}

function bm25(ix, terms, allowed) {
  const scores = new Float32Array(ix.chunks.length);
  const N = ix.chunks.length, k1 = 1.2, b = 0.75;
  for (const t of terms) {
    const re = new RegExp(`(?<![a-z0-9])${t}(?![a-z0-9])`, 'g');
    const tf = new Map();
    let m;
    while ((m = re.exec(ix.haystack))) {
      const d = docAt(ix, m.index);
      tf.set(d, (tf.get(d) || 0) + 1);
    }
    const idf = Math.log(1 + (N - tf.size + 0.5) / (tf.size + 0.5));
    for (const [d, f] of tf) {
      if (allowed && !allowed[d]) continue;
      scores[d] += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * ix.lens[d] / ix.avgLen));
    }
  }
  return scores;
}

// date filters: "2016", "2016-03" or "2016-03-07"; a summary counts if its span overlaps the range
function filterMask(ix, { from, to, kinds }) {
  if (!from && !to && !(kinds && kinds.length)) return null;
  const hi = to ? to + '~' : null;
  const kindSet = kinds && kinds.length ? new Set(kinds) : null;
  return ix.chunks.map(c => {
    if (kindSet && !kindSet.has(c.kind)) return false;
    if (from || to) {
      if (!c.date) return false;
      if (hi && c.date > hi) return false;
      if (from && c.date + '~' < from) return false;
    }
    return true;
  });
}

function topK(scores, k, mask) {
  const idx = [];
  for (let i = 0; i < scores.length; i++) if (scores[i] > 0 && (!mask || mask[i])) idx.push(i);
  return idx.sort((a, b) => scores[b] - scores[a]).slice(0, k);
}

// logs of searches, plays and pages opened match many queries by accident; rank them a little lower
const WEIGHT = { activity: 0.75 };
const WORDS_WEIGHT = 1;

// -> [{ rank, score, file, line, kind, date, title, text, matched: 'meaning'|'words'|'both' }]
async function search(ix, query, { limit = 10, from, to, kinds, perFile = 2, perThread = 3, wordsWeight = WORDS_WEIGHT } = {}) {
  const mask = filterMask(ix, { from, to, kinds });
  const { vectors: q } = await embed([query.replace(/"/g, '')], { query: true });
  const sim = new Float32Array(ix.chunks.length);
  for (let i = 0, o = 0; i < ix.chunks.length; i++, o += ix.dims) {
    if (mask && !mask[i]) continue;
    let s = 0;
    for (let k = 0; k < ix.dims; k++) s += q[k] * ix.vectors[o + k];
    sim[i] = s + 1;   // keep positive so topK keeps it
  }
  const POOL = 150, K = 60;
  const byMeaning = topK(sim, POOL, mask);
  const terms = queryTerms(query);
  const byWords = terms.length ? topK(bm25(ix, terms, mask), POOL, mask) : [];
  const fused = new Map();
  byMeaning.forEach((d, r) => fused.set(d, { score: 1 / (K + r), m: true }));
  byWords.forEach((d, r) => {
    const f = fused.get(d) || { score: 0 };
    f.score += wordsWeight / (K + r);
    f.w = true;
    fused.set(d, f);
  });
  for (const [d, f] of fused) f.score *= WEIGHT[ix.chunks[d].kind] ?? 1;
  // a query that is only a person's name ("Sam", "Sam Lee") puts their dossier first
  const qWords = (query.toLowerCase().match(WORD) || []).filter(w => !STOP.has(w));
  if (qWords.length && qWords.length <= 3) {
    for (const [d, f] of fused) {
      const c = ix.chunks[d];
      if (c.kind !== 'person') continue;
      const name = c.title.toLowerCase().replace(/^dossier: /, '').replace(/\s*\(.*$/, '').match(WORD) || [];   // "Jane (Sam's friend)" is Jane's dossier, not Sam's
      if (qWords.every(w => name.includes(w))) f.score += 2 / K;
    }
  }
  const results = [];
  const seen = new Map(), threads = new Map();
  for (const [d, f] of [...fused].sort((a, b) => b[1].score - a[1].score)) {
    const c = ix.chunks[d];
    const key = `${c.file}|${c.kind}`;
    const n = seen.get(key) || 0;
    if (n >= perFile) continue;
    // one conversation ("Texts with Sam, 2014-02-17, Monday" on many days) gets at most perThread passages, so a
    // name doesn't fill the list with that thread's short greetings
    const thread = c.kind === 'message' && !/^\d{4}-/.test(c.title) ? c.title.replace(/, \d{4}-\d{2}-\d{2}.*$/, '') : null;
    if (thread && (threads.get(thread) || 0) >= perThread) continue;
    seen.set(key, n + 1);
    if (thread) threads.set(thread, (threads.get(thread) || 0) + 1);
    results.push({ rank: results.length + 1, score: +f.score.toFixed(4), file: c.file, line: c.line, kind: c.kind, date: c.date, title: c.title, text: c.text, matched: f.m && f.w ? 'both' : f.m ? 'meaning' : 'words' });
    if (results.length >= limit) break;
  }
  return results;
}

module.exports = { openIndex, search, queryTerms };
