#!/usr/bin/env node
// Search the archive by meaning and keywords (the index from build-index.js).
//
// Usage: node scripts/search-archive.js "what was going on with my job in 2019" [options]
//   --limit N          results to show (default 10)
//   --from DATE        only passages on or after DATE (2016, 2016-03 or 2016-03-07)
//   --to DATE          only passages on or before DATE
//   --kind K[,K...]    only these kinds: day, activity, month, year, person, memory, life, message, link
//   --full             print whole passages instead of the first few lines
//   --json             machine-readable output
// "Quoted phrases" in the query match as exact phrases on the keyword side.

const { openIndex, search } = require('./lib/search');

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const flag = name => { const i = args.indexOf(name); return i >= 0 ? !!args.splice(i, 1) : false; };
const limit = +(opt('--limit') || 10);
const from = opt('--from'), to = opt('--to');
const kinds = (opt('--kind') || '').split(',').filter(Boolean);
const full = flag('--full'), json = flag('--json');
const query = args.join(' ').trim();
if (!query) { console.error('usage: node scripts/search-archive.js "question or keywords" [--limit N] [--from DATE] [--to DATE] [--kind day,month,...] [--full] [--json]'); process.exit(1); }

(async () => {
  const ix = openIndex();
  const results = await search(ix, query, { limit, from, to, kinds });
  if (json) return console.log(JSON.stringify(results, null, 1));
  if (!results.length) return console.log('no matches');
  for (const r of results) {
    console.log(`${r.rank}. ${r.title}  [${r.matched}]\n   ${r.line ? `${r.file}:${r.line}` : r.kind === 'link' ? `(a link, first seen ${r.date})` : `(message text; day entry ${r.file})`}`);
    const text = full ? r.text : r.text.split('\n').slice(0, 4).join('\n').slice(0, 420);
    console.log(text.replace(/^/gm, '   ') + (text.length < r.text.length ? ' …' : '') + '\n');
  }
  console.log(`(index built ${ix.meta.built.slice(0, 16).replace('T', ' ')} UTC, ${ix.chunks.length} passages)`);
})().catch(e => { console.error(e.message || e); process.exit(1); });
