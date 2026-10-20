// Browser history databases copied off a device (scripts/snapshot-browser-history.ps1 every four weeks), in
// _raw/browser-history/<device>-<date>/, one file per browser profile: *History (Chromium: Chrome, Edge, Brave…;
// visits and downloads) and *places.sqlite (Firefox: visits). Copy them while the browser is closed; they're
// SQLite and are opened read-only. Chromium keeps about 90 days of visits; its downloads list doesn't expire.
// Visits synced from another device get their own line ("Brave (phone)" for Brave). Lines show page titles (or
// "site: page"), never full URLs. Snapshots overlap, so a day keeps one line per browser label, and a later
// snapshot that saw more of a day replaces it. Needs node:sqlite (run-source starts Node with the flag).

const fs = require('fs');
const path = require('path');

const root = (ctx) => path.join(ctx.RAW, 'browser-history');
const webkitMs = (us) => Number(BigInt(us) / 1000n) - 11644473600000;
const labelOf = (f) => {
  const b = f.toLowerCase();
  const browser = b.includes('edge') ? 'Edge' : b.includes('chrome') ? 'Chrome' : b.includes('brave') ? 'Brave' : b.includes('firefox') ? 'Firefox' : 'Browser';
  const prof = (b.match(/profile(\d+)/) || [])[1];
  return prof ? `${browser} (profile ${prof})` : browser;
};
function pageName(title, url) {
  if (title && title.trim()) return title.replace(/\s+/g, ' ').trim().slice(0, 90);
  try {
    const u = new URL(url), host = u.hostname.replace(/^(www|m)\./, '');
    let seg = u.pathname.split('/').filter(Boolean).pop() || '';
    try { seg = decodeURIComponent(seg); } catch { /* keep it encoded */ }
    seg = seg.replace(/\.(html?|aspx?|php)$/i, '').replace(/[_+-]/g, ' ').trim();
    return seg && seg.length > 2 && !/^\d+$/.test(seg) ? `${host}: ${seg.slice(0, 60)}` : host;
  } catch { return ''; }
}
const capList = (items, max) => { const u = [...new Set(items.filter(Boolean))]; return u.slice(0, max).join('; ') + (u.length > max ? `; and ${u.length - max} more` : ''); };
const countOf = (l) => Number((l.match(/^- \*\*[^*]+\*\* \((\d+)/) || [])[1] || 0);

module.exports = {
  id: 'browser-history',
  name: 'Browser history',
  describe: 'copies of browser history databases in _raw/browser-history/<device>-<date>/ (scripts/snapshot-browser-history.ps1)',
  folder: 'browser-history',
  node: ['--experimental-sqlite'],
  detect: (ctx) => fs.existsSync(root(ctx)),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    let DatabaseSync;
    try { ({ DatabaseSync } = require('node:sqlite')); } catch { throw new Error('browser-history needs node:sqlite: run it with node --experimental-sqlite'); }
    for (const snap of fs.readdirSync(root(ctx)).map((s) => path.join(root(ctx), s)).filter((p) => fs.statSync(p).isDirectory())) {
      for (const f of fs.readdirSync(snap).filter((f) => /(History|places\.sqlite)$/i.test(f))) {
        const file = path.join(snap, f), who = labelOf(f);
        const synced = who.startsWith('Brave') ? 'Brave (phone)' : who.includes('(') ? who.replace(/\)$/, ', synced device)') : `${who} (synced device)`;
        const ref = { file: ctx.rel(file) };
        const db = new DatabaseSync(file, { readOnly: true });
        const all = (sql) => { const s = db.prepare(sql); s.setReadBigInts(true); return s.all(); };
        const out = [];
        try {
          if (/places\.sqlite$/i.test(f)) {
            for (const r of all('SELECT v.visit_date t, p.title, p.url FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id')) out.push({ kind: 'visit', time: Number(BigInt(r.t) / 1000n), text: pageName(r.title, r.url), data: { label: who } });
          } else {
            const origin = all('PRAGMA table_info(visits)').some((c) => c.name === 'originator_cache_guid');
            for (const r of all(`SELECT v.visit_time t, u.title, u.url${origin ? ', v.originator_cache_guid g' : ''} FROM visits v JOIN urls u ON u.id = v.url`)) out.push({ kind: 'visit', time: webkitMs(r.t), text: pageName(r.title, r.url), data: { label: r.g ? synced : who } });
            try {
              for (const r of all('SELECT start_time t, target_path p FROM downloads WHERE start_time > 0')) {
                const name = path.basename(String(r.p || '')).slice(0, 80);
                if (name) out.push({ kind: 'download', time: webkitMs(r.t), text: name, data: { label: who } });
              }
            } catch { /* no downloads table */ }
          }
        } finally { db.close(); }
        for (const [i, r] of out.entries()) yield { id: `${path.basename(snap)}/${f}:${i}`, ...r, ref };
      }
    }
  },

  lines(records, ctx) {
    const clock = new Intl.DateTimeFormat('en-US', { timeZone: ctx.config.timezone, hour: 'numeric', minute: '2-digit' });
    // one group per snapshot file and label; overlapping snapshots each make a line, and the fullest one stays
    const groups = new Map();
    for (const r of records) {
      const k = `${r.ref.file}\t${r.kind}\t${r.data.label}`;
      (groups.get(k) || groups.set(k, []).get(k)).push(r);
    }
    const best = new Map();
    for (const [k, xs] of groups) {
      const [, kind, label] = k.split('\t');
      const key = `${kind}\t${label}`;
      if (!best.has(key) || xs.length > best.get(key).length) best.set(key, xs);
    }
    const out = [];
    for (const [key, xs] of best) {
      const [kind, label] = key.split('\t');
      xs.sort((a, b) => a.time - b.time);
      const line = kind === 'visit'
        ? { label: `${label} history`, aside: `${xs.length} page visit${xs.length === 1 ? '' : 's'}, from ${clock.format(new Date(xs[0].time))}`, text: capList(xs.map((x) => x.text), 15), ref: xs[0].ref }
        : { label: `${label} downloads`, aside: `${xs.length}`, text: capList(xs.map((x) => x.text), 12), ref: xs[0].ref };
      // a later snapshot that saw more of the day replaces the line
      line.replaces = (old) => xs.length > countOf(old);
      out.push(line);
    }
    return out;
  },
};
