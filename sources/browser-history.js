// Browser history databases copied off a device (scripts/snapshot-browser-history.ps1 every four weeks), in
// _raw/browser-history/<device>-<date>/, one file per browser profile: *History (Chromium: Chrome, Edge, Brave…;
// visits and downloads), *places.sqlite (Firefox: visits) and *History.db (Safari: visits). From a Mac, also
// *QuarantineEventsV2 (~/Library/Preferences/com.apple.LaunchServices.QuarantineEventsV2: every file any app
// downloaded, kept after the files are deleted). Copy them while the browser is closed; they're SQLite and are
// opened read-only. Chromium keeps about 90 days of visits; its downloads list doesn't expire.
// Visits synced from another device get their own line ("Brave (phone)" for Brave). Snapshots of a device other
// than this PC (folders not named pc-<date>) put the device in the label: "Firefox (MacBook)" for MacBook-<date>/.
// Lines show page titles (or "site: page"), never full URLs. Snapshots overlap, so a day keeps one line per
// browser label, and a later snapshot that saw more of a day replaces it. Needs node:sqlite (run-source starts
// Node with the flag).

const fs = require('fs');
const path = require('path');
const { zoneAt } = require('../scripts/lib/local-time');

const root = (ctx) => path.join(ctx.RAW, 'browser-history');
const webkitMs = (us) => Number(BigInt(us) / 1000n) - 11644473600000;
const macMs = (s) => Math.round((Number(s) + 978307200) * 1000);
const labelOf = (f, device) => {
  const b = f.toLowerCase();
  const browser = /quarantine/.test(b) ? 'Mac' : b.includes('edge') ? 'Edge' : b.includes('chrome') ? 'Chrome' : b.includes('brave') ? 'Brave' : b.includes('firefox') ? 'Firefox' : b.includes('safari') || /history\.db$/.test(b) ? 'Safari' : 'Browser';
  if (browser === 'Mac') return device || 'Mac'; // the system download log: "MacBook downloads"
  const notes = [device, (b.match(/profile(\d+)/) || [])[1] && `profile ${b.match(/profile(\d+)/)[1]}`].filter(Boolean);
  return notes.length ? `${browser} (${notes.join(', ')})` : browser;
};
// a download's name from the macOS log, which keeps URLs rather than file names
function downloadName(dataUrl, originUrl) {
  try {
    const u = new URL(dataUrl);
    let seg = u.protocol === 'data:' ? '' : u.pathname.split('/').filter(Boolean).pop() || '';
    try { seg = decodeURIComponent(seg); } catch { /* keep it encoded */ }
    seg = seg.replace(/-$/, '');
    let host = '';
    try { host = new URL(originUrl || dataUrl).hostname.replace(/^(www|m)\./, ''); } catch { /* no origin */ }
    const named = /\.[a-z0-9]{2,5}$/i.test(seg) && seg.length < 70 && !/^[0-9a-f]{24,}\./i.test(seg);
    return named ? (host ? `${seg} (${host})` : seg) : host ? `a file from ${host}` : '';
  } catch { return ''; }
}
// config.browserHistory.hideTitles: host patterns (regex source strings) whose pages show as the site name only,
// for admin tools whose titles carry other people's details (a research registry's participant pages, error
// reports quoting users)
let hidden = null;
const hideTitle = (url) => {
  if (!hidden) hidden = ((require('../scripts/lib/config').browserHistory || {}).hideTitles || []).map((s) => new RegExp(s, 'i'));
  if (!hidden.length) return null;
  try { const host = new URL(url).hostname; return hidden.some((re) => re.test(host)) ? host.replace(/^(www|m)\./, '') : null; } catch { return null; }
};
function pageName(title, url) {
  const site = hideTitle(url);
  if (site) return site;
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
      const device = path.basename(snap).replace(/[-_ ]?\d{4}-\d{2}-\d{2}$/, '');
      for (const f of fs.readdirSync(snap).filter((f) => /(History|places\.sqlite|History\.db|QuarantineEventsV2)$/i.test(f))) {
        const file = path.join(snap, f), who = labelOf(f, /^pc$/i.test(device) ? '' : device);
        const synced = who.startsWith('Brave') ? 'Brave (phone)' : who.includes('(') ? who.replace(/\)$/, ', synced device)') : `${who} (synced device)`;
        const ref = { file: ctx.rel(file) };
        const db = new DatabaseSync(file, { readOnly: true });
        const all = (sql) => { const s = db.prepare(sql); s.setReadBigInts(true); return s.all(); };
        const out = [];
        try {
          if (/places\.sqlite$/i.test(f)) {
            for (const r of all('SELECT v.visit_date t, p.title, p.url FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id')) out.push({ kind: 'visit', time: Number(BigInt(r.t) / 1000n), text: pageName(r.title, r.url), data: { label: who } });
          } else if (/History\.db$/i.test(f)) {
            // Safari: seconds since 2001; origin 1 is a visit synced through iCloud from another Apple device
            for (const r of all('SELECT v.visit_time t, v.title, i.url, v.origin o FROM history_visits v JOIN history_items i ON i.id = v.history_item WHERE v.redirect_destination IS NULL OR v.title IS NOT NULL')) {
              out.push({ kind: 'visit', time: macMs(r.t), text: pageName(r.title, r.url), data: { label: Number(r.o) === 1 ? synced : who } });
            }
          } else if (/QuarantineEventsV2$/i.test(f)) {
            for (const r of all('SELECT LSQuarantineTimeStamp t, LSQuarantineAgentName a, LSQuarantineDataURLString u, LSQuarantineOriginURLString o FROM LSQuarantineEvent WHERE LSQuarantineTimeStamp > 0')) {
              const name = downloadName(String(r.u || ''), String(r.o || ''));
              if (name) out.push({ kind: 'download', time: macMs(r.t), text: name, data: { label: who } });
            }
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
    // on the owner's clock then (config.timezones: a 2018 visit in California reads in Pacific time)
    const clocks = new Map();
    const clockAt = (ms) => { const z = zoneAt(ms); if (!clocks.has(z)) clocks.set(z, new Intl.DateTimeFormat('en-US', { timeZone: z, hour: 'numeric', minute: '2-digit' })); return clocks.get(z).format(new Date(ms)); };
    const clock = { format: (d) => clockAt(d.getTime()) };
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
