// Soul Dox viewer — search by meaning. Searches the index that scripts/build-index.js writes, with
// scripts/lib/search.js (embedding similarity and keywords, merged), and links each passage to its page.
// The index and the embedding model load on the first search (a few seconds) and the index reloads after a
// rebuild. Needs the kit's packages (npm install) and a built index; without them it says so.
'use strict';
const fs = require('fs');
const path = require('path');
const { INDEX } = require('../scripts/lib/paths');

function createMeaning(ROOT, { log }) {
  const META = path.join(INDEX, 'meta.json');
  let lib = null, loaded = null;   // loaded: { stamp, ix }
  const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

  // A message passage is dated by local day; its day file is filed by UTC, so a late-evening message can sit
  // in the next day's file. Failing both, the month.
  function hrefFor(r) {
    let m;
    if ((m = r.file.match(/^timeline\/daily\/(\d{4}-\d{2}-\d{2})\.md$/))) {
      if ((r.kind !== 'message' && r.kind !== 'link') || exists(r.file)) return `#/d/${m[1]}`;
      const next = new Date(Date.parse(`${m[1]}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
      return exists(`timeline/daily/${next}.md`) ? `#/d/${next}` : `#/m/${m[1].slice(0, 7)}`;
    }
    if ((m = r.file.match(/^timeline\/monthly\/(\d{4}-\d{2})\.md$/))) return `#/m/${m[1]}`;
    if ((m = r.file.match(/^timeline\/yearly\/(\d{4})\.md$/))) return `#/y/${m[1]}`;
    if ((m = r.file.match(/^people\/([a-z0-9-]+)\.md$/))) return `#/p/${m[1]}`;
    return `#/doc/${r.file}`;
  }

  async function search(q, { kinds = [], limit = 30, from = null, to = null } = {}) {
    if (!q.trim()) return { results: [] };
    if (!fs.existsSync(META)) return { unavailable: 'There is no search index yet. Build it with: node scripts/build-index.js --messages' };
    try {
      lib = lib || require('../scripts/lib/search');
      const stamp = fs.statSync(META).mtimeMs;
      if (!loaded || loaded.stamp !== stamp) {
        const t = Date.now();
        loaded = { stamp, ix: lib.openIndex() };
        log(`search index loaded: ${loaded.ix.chunks.length} passages in ${Date.now() - t} ms`);
      }
      const t = Date.now();
      const results = await lib.search(loaded.ix, q, { limit, from, to, kinds });
      const { meta } = loaded.ix;
      return { q, ms: Date.now() - t, built: meta.built, count: loaded.ix.chunks.length, messages: Boolean(meta.messages), results: results.map((r) => ({ ...r, href: hrefFor(r) })) };
    } catch (e) {
      if (e.code === 'MODULE_NOT_FOUND') return { unavailable: "Search by meaning needs the kit's packages: run npm install in soul-dox-kit, then restart the viewer." };
      throw e;
    }
  }
  return { search };
}

module.exports = { createMeaning };
