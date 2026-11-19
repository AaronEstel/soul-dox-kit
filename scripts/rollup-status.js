#!/usr/bin/env node
// Track which monthly/yearly summaries exist and which are stale.
//
// Each summary ends with a stamp recording what it was built from; a summary is stale when its period's
// daily files now cite a source the stamp doesn't list, or a listed source has grown by 25%+ (and 5+).
// The rules are in lib/rollup-rules.js, which the viewer uses too.
// A stale month's line ends with the command that prints just what's new, so a
// summary can be revised from that rather than rewritten from everything.
//
// Months with fewer than SPARSE_DAYS days of data get no monthly file, and years
// with fewer than YEARLY_ONLY_DAYS get no monthly files at all; both are covered
// directly by the yearly summary, written from the daily files.
//
// Usage:
//   node scripts/rollup-status.js                    # per-year overview
//   node scripts/rollup-status.js --stamp 2006       # write/refresh stamp on timeline/yearly/2006.md
//   node scripts/rollup-status.js --stamp 2019-03 2019-04   # ...on several summaries at once

const fs   = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT        = DATA;
const DAILY_DIR   = path.join(ROOT, 'timeline/daily');
const MONTHLY_DIR = path.join(ROOT, 'timeline/monthly');
const YEARLY_DIR  = path.join(ROOT, 'timeline/yearly');
const { SPARSE_DAYS, YEARLY_ONLY_DAYS, FIRST_YEAR, sourceKey, staleReasons } = require('./lib/rollup-rules');

// Every day file read once: month → { days, sources: {key: count}, files: {key: Set of cited paths} }
function tallyAll() {
  const months = new Map();
  for (const f of fs.readdirSync(DAILY_DIR)) {
    if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(f)) continue;
    const m = f.slice(0, 7);
    const t = months.get(m) || months.set(m, { days: 0, sources: {}, files: {} }).get(m);
    t.days++;
    for (const [, tag] of fs.readFileSync(path.join(DAILY_DIR, f), 'utf8').matchAll(/\*Source: ([^*]+)\*/g)) {
      const k = sourceKey(tag);
      t.sources[k] = (t.sources[k] || 0) + 1;
      (t.files[k] ||= new Set()).add(tag.trim());
    }
  }
  return months;
}
const MONTHS = tallyAll();

// period ("YYYY" or "YYYY-MM") → { days, sources: {key: count} }
function tally(period) {
  if (period.length === 7) { const t = MONTHS.get(period); return { days: t ? t.days : 0, sources: t ? { ...t.sources } : {} }; }
  const out = { days: 0, sources: {} };
  for (const [m, t] of MONTHS) {
    if (!m.startsWith(period)) continue;
    out.days += t.days;
    for (const [k, n] of Object.entries(t.sources)) out.sources[k] = (out.sources[k] || 0) + n;
  }
  return out;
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

// The source-dump.js command that prints what a stale month's summary hasn't seen: the plugins whose folders
// hold the files its new or grown sources cite. Sources with no dump are read from the day files.
let pluginFolders = null;
function whatToRead(month, reasons) {
  if (reasons.some((r) => !r.key)) return `source-dump.js ${month} --days`;
  if (!pluginFolders) {
    pluginFolders = [];
    try {
      const { findPlugins, context } = require('./lib/plugins');
      const ctx = context();
      for (const p of findPlugins().values()) {
        const dumps = p.dump && (typeof p.dump !== 'object' || Object.values(p.dump).some(Boolean));
        for (const f of [].concat(typeof p.folder === 'function' ? p.folder(ctx) : p.folder || []).filter(Boolean)) pluginFolders.push({ id: p.id, dumps, folder: `_raw/${String(f).replace(/\\/g, '/').replace(/\/$/, '')}/` });
      }
    } catch { /* a plugin that won't load: no hint */ }
  }
  const ids = new Set();
  for (const r of reasons) {
    for (const file of MONTHS.get(month).files[r.key] || []) {
      const hits = pluginFolders.filter((p) => `${file}/`.startsWith(p.folder));
      const longest = Math.max(0, ...hits.map((p) => p.folder.length));
      for (const p of hits) if (p.folder.length === longest && p.dumps) ids.add(p.id);
    }
  }
  const cites = `--cites=${reasons.map((r) => r.key).sort().join(',')}`;
  return ids.size ? `source-dump.js ${month} --days ${cites} --only=${[...ids].sort().join(',')}` : `source-dump.js ${month} --days-only ${cites}`;
}

// ── --stamp ──
const stampIdx = process.argv.indexOf('--stamp');
if (stampIdx !== -1) {
  const periods = process.argv.slice(stampIdx + 1).filter((a) => !a.startsWith('--'));
  if (!periods.length || periods.some((p) => !/^\d{4}(-\d{2})?$/.test(p))) { console.error('Usage: --stamp YYYY | YYYY-MM [more…]'); process.exit(1); }
  let failed = false;
  for (const period of periods) {
    const file = summaryPath(period);
    if (!fs.existsSync(file)) { console.error(`No summary at ${path.relative(ROOT, file)}`); failed = true; continue; }
    const t = tally(period);
    const stamp = `<!-- rollup: ${JSON.stringify({ date: new Date().toISOString().slice(0, 10), ...t })} -->`;
    const text = fs.readFileSync(file, 'utf8').replace(/\n*<!-- rollup: .* -->\n?/, '');
    fs.writeFileSync(file, `${text.trimEnd()}\n\n${stamp}\n`);
    console.log(`Stamped ${path.relative(ROOT, file)}: ${t.days} days, ${Object.keys(t.sources).length} sources`);
  }
  process.exit(failed ? 1 : 0);
}

// ── Overview ──
const months = [...MONTHS.keys()].filter(m => +m.slice(0, 4) >= FIRST_YEAR).sort();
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
    r.length ? stale.push(`${m.slice(5)} (${r.map((x) => x.text).join(', ')}) → ${whatToRead(m, r)}`) : done++;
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
