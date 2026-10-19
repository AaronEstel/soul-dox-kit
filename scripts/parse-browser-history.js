#!/usr/bin/env node
// Parse browser history databases copied off a device into daily timeline entries.
//   node --experimental-sqlite scripts/parse-browser-history.js [snapshot-folder]
// Snapshots live in _raw/browser-history/<device>-<date>/, one file per browser profile:
//   *History        Chromium (Chrome, Edge, Brave...): visits + downloads
//   *places.sqlite  Firefox: visits
// Copy the files while the browser is closed or with Copy-Item (they're SQLite; never write to the originals).
// Chromium keeps only ~90 days of visits, but its downloads list doesn't expire.
// Lines show page titles (or "site: page"), never full URLs, so query strings and tokens stay out.
// Visits synced from another device (Chromium's originator_cache_guid) get their own line;
// for Brave that device is usually the owner's phone, labeled "Brave (phone)".
// Snapshots overlap (scripts/snapshot-browser-history.ps1 runs every four weeks), so a day already
// in the timeline keeps one line per browser label: the one with the most visits wins.

const fs = require('fs');
const path = require('path');
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) { console.error('Run with: node --experimental-sqlite scripts/parse-browser-history.js'); process.exit(1); }
const { maskPII } = require('./lib/pii');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const ROOT = path.join(findRaw(), 'browser-history');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const snapshots = process.argv.slice(2).filter(a => !a.startsWith('--') && !/^\d{4}/.test(a)); // a leading year is a --dry date filter
const dirs = snapshots.length ? snapshots.map(s => path.join(ROOT, s)) : fs.readdirSync(ROOT).map(s => path.join(ROOT, s)).filter(p => fs.statSync(p).isDirectory());

const webkitToMs = (us) => Number(BigInt(us) / 1000n) - 11644473600000;
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const NY = new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, hour: 'numeric', minute: '2-digit' });
const label = (file) => {
  const b = file.toLowerCase();
  const browser = b.includes('edge') ? 'Edge' : b.includes('chrome') ? 'Chrome' : b.includes('brave') ? 'Brave' : b.includes('firefox') ? 'Firefox' : 'Browser';
  const prof = (b.match(/profile(\d+)/) || [])[1];
  return prof ? `${browser} (profile ${prof})` : browser;
};
function pageName(title, url) {
  if (title && title.trim()) return title.replace(/\s+/g, ' ').trim().slice(0, 90);
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m)\./, '');
    let seg = u.pathname.split('/').filter(Boolean).pop() || '';
    try { seg = decodeURIComponent(seg); } catch (e) {}
    seg = seg.replace(/\.(html?|aspx?|php)$/i, '').replace(/[_+-]/g, ' ').trim();
    return seg && seg.length > 2 && !/^\d+$/.test(seg) ? `${host}: ${seg.slice(0, 60)}` : host;
  } catch (e) { return ''; }
}
const capList = (items, max) => {
  const u = [...new Set(items.filter(Boolean))];
  return u.slice(0, max).join('; ') + (u.length > max ? `; and ${u.length - max} more` : '');
};

const byDate = new Map();
const add = (d, line) => { if (!byDate.has(d)) byDate.set(d, []); byDate.get(d).push(line); };
const stats = [];
for (const dir of dirs) {
  for (const f of fs.readdirSync(dir)) {
    if (!/(History|places\.sqlite)$/i.test(f)) continue; // e.g. snapshot.log
    const file = path.join(dir, f);
    const src = path.relative(path.join(ROOT, '..', '..'), file).replace(/\\/g, '/');
    const who = label(f);
    const db = new DatabaseSync(file, { readOnly: true });
    const all = (sql) => { const s = db.prepare(sql); s.setReadBigInts(true); return s.all(); };
    const visits = new Map(), synced = new Map(), downloads = new Map();
    try {
      if (/places\.sqlite$/i.test(f)) {
        for (const r of all('SELECT v.visit_date t, p.title, p.url FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id')) {
          const ms = Number(BigInt(r.t) / 1000n); const d = utcDate(ms);
          if (!visits.has(d)) visits.set(d, []); visits.get(d).push({ ms, name: pageName(r.title, r.url) });
        }
      } else {
        const hasOrigin = all('PRAGMA table_info(visits)').some(c => c.name === 'originator_cache_guid');
        for (const r of all(`SELECT v.visit_time t, u.title, u.url${hasOrigin ? ', v.originator_cache_guid g' : ''} FROM visits v JOIN urls u ON u.id = v.url`)) {
          const ms = webkitToMs(r.t); const d = utcDate(ms);
          const into = r.g ? synced : visits;
          if (!into.has(d)) into.set(d, []); into.get(d).push({ ms, name: pageName(r.title, r.url) });
        }
        try {
          for (const r of all('SELECT start_time t, target_path p, total_bytes b FROM downloads WHERE start_time > 0')) {
            const ms = webkitToMs(r.t); const d = utcDate(ms);
            const name = path.basename(String(r.p || '')).slice(0, 80);
            if (!name) continue;
            if (!downloads.has(d)) downloads.set(d, []); downloads.get(d).push(name);
          }
        } catch (e) { /* no downloads table */ }
      }
    } finally { db.close(); }
    let nv = 0, ns = 0, nd = 0;
    const syncedWho = who.startsWith('Brave') ? 'Brave (phone)' : who.includes('(') ? who.replace(/\)$/, ', synced device)') : `${who} (synced device)`;
    const visitLines = (map, label) => {
      let n = 0;
      for (const [d, xs] of map) {
        xs.sort((a, b) => a.ms - b.ms);
        add(d, `- **${label} history** (${xs.length} page visit${xs.length === 1 ? '' : 's'}, from ${NY.format(new Date(xs[0].ms))}): ${capList(xs.map(x => x.name), 15)} — *Source: ${src}*`);
        n += xs.length;
      }
      return n;
    };
    nv = visitLines(visits, who);
    ns = visitLines(synced, syncedWho);
    for (const [d, xs] of downloads) { add(d, `- **${who} downloads** (${xs.length}): ${capList(xs, 12)} — *Source: ${src}*`); nd += xs.length; }
    stats.push(`${path.basename(dir)}/${f}: ${nv} visits on ${visits.size} days, ${ns} synced visits on ${synced.size} days, ${nd} downloads on ${downloads.size} days`);
  }
}

if (process.argv.includes('--dry')) {
  const want = process.argv.find(a => /^\d{4}-/.test(a));
  for (const [d, lines] of [...byDate].sort()) if (!want || d.startsWith(want)) for (const l of lines) console.log(d, l.replace(/ — \*Source:.*$/, '').slice(0, 300));
  console.log(stats.join('\n'));
  process.exit(0);
}
// "- **Edge (profile 1) history** (12 page visits, ...)" -> key "Edge (profile 1) history", count 12
const keyOf = (l) => (l.match(/^- \*\*([^*]+ (?:history|downloads))\*\* \(/) || [])[1];
const countOf = (l) => Number((l.match(/^- \*\*[^*]+\*\* \((\d+)/) || [])[1] || 0);
function appendLines(filePath, dateStr, newLines) {
  newLines = newLines.map(maskPII);
  const exists = fs.existsSync(filePath);
  const lines = exists ? fs.readFileSync(filePath, 'utf8').trimEnd().split('\n') : [`# ${dateStr}`, '', '## Events'];
  let changed = false;
  for (const nl of newLines) {
    if (lines.includes(nl)) continue;
    const k = keyOf(nl);
    const i = k ? lines.findIndex(l => keyOf(l) === k) : -1;
    if (i === -1) { lines.push(nl); changed = true; }
    else if (countOf(nl) > countOf(lines[i])) { lines[i] = nl; changed = true; } // a later snapshot saw more of that day
  }
  if (!changed) return 'skipped';
  if (!exists) fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.join('\n') + '\n');
  return exists ? 'updated' : 'created';
}
let created = 0, updated = 0, skipped = 0;
for (const [d, lines] of [...byDate].sort()) {
  const r = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
  if (r === 'created') created++; else if (r === 'updated') updated++; else skipped++;
}
console.log(stats.join('\n'));
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
