#!/usr/bin/env node
// Track which monthly/yearly summaries exist and which are stale.
//
// Each summary ends with a stamp recording what it was built from:
//   <!-- rollup: {"date":"2026-10-12","days":16,"sources":{"facebook":21,"amazon":5}} -->
// A summary is stale when its period's daily files now cite a source the stamp
// doesn't list, or a listed source's entry count has grown by 25%+ (and 5+).
//
// Months with fewer than SPARSE_DAYS days of data get no monthly file, and years
// with fewer than YEARLY_ONLY_DAYS get no monthly files at all; both are covered
// directly by the yearly summary, written from the daily files.
//
// Usage:
//   node scripts/rollup-status.js                 # per-year overview
//   node scripts/rollup-status.js --stamp 2006    # write/refresh stamp on timeline/yearly/2006.md
//   node scripts/rollup-status.js --stamp 2019-03 # write/refresh stamp on timeline/monthly/2019-03.md

const fs   = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT        = DATA;
const DAILY_DIR   = path.join(ROOT, 'timeline/daily');
const MONTHLY_DIR = path.join(ROOT, 'timeline/monthly');
const YEARLY_DIR  = path.join(ROOT, 'timeline/yearly');
const SPARSE_DAYS = 5;
const YEARLY_ONLY_DAYS = 60;
const FIRST_YEAR  = 2006; // earlier dailies are one-offs or misdated (1970 epoch, 2001 Gmail)

function sourceKey(tag) {
  let m;
  if ((m = tag.match(/_raw\/google\/extracted\/Takeout\/([^/]+)/))) return `google/${m[1]}`;
  if ((m = tag.match(/_raw\/llm-chats\/([^/]+)/))) return `llm-chats/${m[1]}`;
  if ((m = tag.match(/_raw\/([^/ *]+)/))) return m[1].toLowerCase();
  if (/^Claude\//.test(tag)) return 'llm-chats/Claude';
  if (/Roam Research/.test(tag)) return 'roam';
  if (/DeviantArt/.test(tag)) return 'deviantart';
  return 'other';
}

// period ("YYYY" or "YYYY-MM") → { days, sources: {key: count} }
function tally(period) {
  const files = fs.readdirSync(DAILY_DIR).filter(f => f.startsWith(period) && f.endsWith('.md'));
  const sources = {};
  for (const f of files) {
    const text = fs.readFileSync(path.join(DAILY_DIR, f), 'utf8');
    for (const [, tag] of text.matchAll(/\*Source: ([^*]+)\*/g)) {
      const k = sourceKey(tag);
      sources[k] = (sources[k] || 0) + 1;
    }
  }
  return { days: files.length, sources };
}

function summaryPath(period) {
  return period.length === 4
    ? path.join(YEARLY_DIR, `${period}.md`)
    : path.join(MONTHLY_DIR, `${period}.md`);
}

function readStamp(file) {
  if (!fs.existsSync(file)) return null;
  const m = fs.readFileSync(file, 'utf8').match(/<!-- rollup: (\{.*\}) -->/);
  return m ? JSON.parse(m[1]) : { date: null, days: 0, sources: {} }; // unstamped = legacy
}

// Returns list of reasons the summary is stale (empty = current)
function staleReasons(stamp, now) {
  if (!stamp.date) return ['no stamp (written before tracking)'];
  const reasons = [];
  for (const [k, n] of Object.entries(now.sources)) {
    const was = stamp.sources[k] || 0;
    if (!was) reasons.push(`new source ${k} (${n})`);
    else if (n - was >= 5 && n >= was * 1.25) reasons.push(`${k} ${was}→${n}`);
  }
  return reasons;
}

// ── --stamp ──
const stampIdx = process.argv.indexOf('--stamp');
if (stampIdx !== -1) {
  const period = process.argv[stampIdx + 1];
  if (!/^\d{4}(-\d{2})?$/.test(period || '')) { console.error('Usage: --stamp YYYY | YYYY-MM'); process.exit(1); }
  const file = summaryPath(period);
  if (!fs.existsSync(file)) { console.error(`No summary at ${path.relative(ROOT, file)}`); process.exit(1); }
  const t = tally(period);
  const stamp = `<!-- rollup: ${JSON.stringify({ date: new Date().toISOString().slice(0, 10), ...t })} -->`;
  const text = fs.readFileSync(file, 'utf8').replace(/\n*<!-- rollup: .* -->\n?/, '');
  fs.writeFileSync(file, `${text.trimEnd()}\n\n${stamp}\n`);
  console.log(`Stamped ${path.relative(ROOT, file)}: ${t.days} days, ${Object.keys(t.sources).length} sources`);
  process.exit(0);
}

// ── Overview ──
const months = [...new Set(fs.readdirSync(DAILY_DIR).map(f => f.slice(0, 7)))]
  .filter(m => /^\d{4}-\d{2}$/.test(m) && +m.slice(0, 4) >= FIRST_YEAR)
  .sort();
const years = [...new Set(months.map(m => m.slice(0, 4)))];

for (const y of years) {
  const todo = [], stale = [];
  let sparse = 0, done = 0;
  const yearlyOnly = tally(y).days < YEARLY_ONLY_DAYS;
  for (const m of months.filter(m => m.startsWith(y))) {
    const now = tally(m);
    const stamp = readStamp(summaryPath(m));
    if ((yearlyOnly || now.days < SPARSE_DAYS) && !stamp) { sparse++; continue; }
    if (!stamp) { todo.push(m.slice(5)); continue; }
    const r = staleReasons(stamp, now);
    r.length ? stale.push(`${m.slice(5)} (${r.join(', ')})`) : done++;
  }
  const yStamp = readStamp(summaryPath(y));
  const yState = !yStamp ? (todo.length || stale.length ? 'waiting on months' : 'READY')
    : staleReasons(yStamp, tally(y)).length ? 'STALE' : 'current';
  let line = `${y}  yearly: ${yState.padEnd(17)} months: ${done} current`;
  if (sparse) line += `, ${sparse} sparse`;
  if (todo.length) line += `, to do: ${todo.join(' ')}`;
  console.log(line);
  for (const s of stale) console.log(`        stale ${s}`);
}
