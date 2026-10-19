// Local text embeddings for the archive search: transformers.js running an ONNX model on this machine.
// The model downloads once from Hugging Face into the kit's .cache/models/ (gitignored); nothing from the
// archive leaves the machine. Default: bge-small-en-v1.5 (384 dimensions, English).
//
// Passages (build-index.js) are embedded on the GPU through DirectML on Windows (any DirectX 12 card: ~130
// passages/s on an RTX 2060 versus ~5/s on the CPU), falling back to the CPU. Queries are embedded on the CPU,
// which loads in under half a second, takes ~30 ms a query, and gives the same vectors as the GPU's fp16.
// SOULDOX_EMBED_DEVICE=cpu|dml forces the passage device; SOULDOX_EMBED_MODEL picks another feature-extraction
// model (rebuild the index after changing it).

const path = require('path');
const { KIT } = require('./paths');

const MODEL = process.env.SOULDOX_EMBED_MODEL || 'Xenova/bge-small-en-v1.5';
// bge models expect this instruction in front of a search query (not in front of the passages)
const QUERY_PREFIX = /bge-.*-en/i.test(MODEL) ? 'Represent this sentence for searching relevant passages: ' : '';
const POOLING = /bge-/i.test(MODEL) ? 'cls' : 'mean';

const CPU = { device: 'cpu', dtype: 'fp32' };
const extractors = {};   // 'passages' | 'queries' -> { ex, device }

async function load(role) {
  if (extractors[role]) return extractors[role].ex;
  const { pipeline, env } = require('@huggingface/transformers');
  env.cacheDir = path.join(KIT, '.cache', 'models');
  const wanted = process.env.SOULDOX_EMBED_DEVICE || (process.platform === 'win32' ? 'dml' : 'cpu');
  const tries = role === 'queries' || wanted === 'cpu' ? [CPU] : [{ device: wanted, dtype: 'fp16' }, CPU];
  let lastErr;
  for (const opts of tries) {
    try {
      extractors[role] = { ex: await pipeline('feature-extraction', MODEL, opts), device: opts.device };
      return extractors[role].ex;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// texts -> { dims, vectors: Float32Array(texts.length * dims) }, each vector unit length
async function embed(texts, { query = false } = {}) {
  const ex = await load(query ? 'queries' : 'passages');
  const out = await ex(query ? texts.map(t => QUERY_PREFIX + t) : texts, { pooling: POOLING, normalize: true });
  const dims = out.dims[out.dims.length - 1];
  return { dims, vectors: Float32Array.from(out.data) };
}

module.exports = { embed, MODEL, device: () => extractors.passages?.device };
