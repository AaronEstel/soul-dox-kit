// What survived in an old Android phone's full `adb backup`, unpacked (adb backup -> .ab -> tar) so each app's
// files sit under _raw/<dir>/extracted/apps/<package>/. The phone is config.devices.adbBackup: { dir, short (used in
// labels), contactDirs (SMS Import/Export folders whose contacts and names.json also name numbers) }.
//   Calls (contacts2.db, the last 500): "**Calls: Name**" per person per day, as texts.js writes them; numbers
//     resolve through the phone's contacts, the call log's names, the contactDirs and meta/aliases.json; unknown
//     numbers are left out.
//   Stock browser (browser2.db): history keeps each page's LAST visit, so a day lists pages last visited then;
//     bookmarks go by the day they were made (synced through Google, so some predate the phone).
//   Reddit is fun (browserhistory.db): links opened from the app.
//   TagTime (timepiedata): the pings answered, each with its time and tags, as a line a day.
//   Google Maps (da_destination_history, search_history.db): directions asked for and searches, a line a day each.
//   Pandora (pandora.db): stations made.
// Texts aren't in an adb backup (the telephony provider refuses); see scripts/convert-gosms-backup.js.

const fs = require('fs');
const path = require('path');
const { aliasResolver, norm, CALL_TYPES } = require('../scripts/lib/android-sms');

// TagTime tags as typed, spelled out where the meaning is plain; the rest stay as they were
const TAGS = { wrk: 'work', drvng: 'driving', lnch: 'lunch', shwr: 'shower', wrt: 'writing', jrnl: 'journaling', tlkng: 'talking', mov: 'movie', nofic: 'nonfiction', cmx: 'comics', fb: 'Facebook', game: 'gaming', eat: 'eating' };
const toMs = (v) => { let n = Number(v); if (!n) return 0; if (n < 1e11) n *= 1000; else if (n > 1e14) n = Math.floor(n / 1000); return n; };
const JUNK = /^(google\.com: (search|url)|Webpage not available|Redirecting\.*|Categories|Contact|Search settings - Search Help|Message From Your SMS Contact)$/;
const tally = (items) => { const n = {}; for (const x of items.filter((x) => x && !JUNK.test(x))) n[x] = (n[x] || 0) + 1; return Object.entries(n).map(([k, c]) => (c > 1 ? `${k} (${c})` : k)); };
const capList = (items, max) => { const u = [...new Set(items.filter(Boolean))]; return u.slice(0, max).join('; ') + (u.length > max ? `; and ${u.length - max} more` : ''); };
function pageName(title, url) {
  if (title && title.trim() && !/^https?:\/\//.test(title.trim())) return title.replace(/\s+/g, ' ').trim().slice(0, 90);
  try {
    const u = new URL(url), host = u.hostname.replace(/^(www|m|i)\./, '');
    let seg = u.pathname.split('/').filter(Boolean).pop() || '';
    try { seg = decodeURIComponent(seg); } catch { /* keep it encoded */ }
    seg = seg.replace(/\.(html?|aspx?|php)$/i, '').replace(/[_+-]/g, ' ').trim();
    return seg && seg.length > 2 && !/^\d+$/.test(seg) ? `${host}: ${seg.slice(0, 60)}` : host;
  } catch { return ''; }
}
function redditLink(uri) {
  try {
    const u = new URL(uri), m = u.pathname.match(/^\/r\/([^/]+)(?:\/comments\/[^/]+\/([^/]+))?/i);
    if (m) return m[2] ? `r/${m[1]}: ${m[2].replace(/_/g, ' ').slice(0, 70)}` : `r/${m[1]}`;
    return u.hostname.replace(/^(www|m|i)\./, '');
  } catch { return ''; }
}

module.exports = {
  id: 'adb-backup',
  name: 'Old phone (adb backup)',
  describe: "an old Android phone's adb backup, unpacked under _raw/<dir>/extracted/apps/ (config.devices.adbBackup)",
  folder: 'old-devices',
  node: ['--experimental-sqlite'],
  detect: (ctx) => Boolean((ctx.config.devices || {}).adbBackup?.dir),
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const { DatabaseSync } = require('node:sqlite');
    const ADB = ctx.config.devices.adbBackup;
    const apps = path.join(ctx.RAW, ADB.dir, 'extracted', 'apps');
    const open = (rel) => new DatabaseSync(path.join(apps, rel), { readOnly: true });
    const rows = (db, sql) => { const s = db.prepare(sql); s.setReadBigInts(true); return s.all(); };
    const ref = (rel) => ({ file: `_raw/${ADB.dir}/extracted/apps/${rel}` });

    // calls
    const C = 'com.android.providers.contacts/db/contacts2.db';
    const db = open(C);
    const resolve = aliasResolver();
    const names = {}, labels = { numbers: {}, contacts: {} };
    for (const r of rows(db, `SELECT d.data1 num, rc.display_name name FROM data d JOIN raw_contacts rc ON rc._id = d.raw_contact_id
        JOIN mimetypes m ON m._id = d.mimetype_id WHERE m.mimetype = 'vnd.android.cursor.item/phone_v2' AND rc.deleted = 0`)) if (r.num && r.name) names[norm(r.num)] ||= r.name;
    for (const rel of ADB.contactDirs || []) {
      const other = path.join(ctx.RAW, rel);
      if (!fs.existsSync(other)) continue;
      const cf = fs.readdirSync(other).filter((f) => /^contacts-.*\.json$/.test(f)).sort().pop();
      for (const c of cf ? JSON.parse(fs.readFileSync(path.join(other, cf), 'utf8')) : []) {
        for (const r of c.raw_contacts || []) for (const d of r.contacts_data || []) if (d.mimetype === 'vnd.android.cursor.item/phone_v2' && d.data1 && c.display_name !== 'Me') names[norm(d.data1)] ||= c.display_name;
      }
      if (fs.existsSync(path.join(other, 'names.json'))) { const l = JSON.parse(fs.readFileSync(path.join(other, 'names.json'), 'utf8')); Object.assign(labels.numbers, l.numbers || {}); Object.assign(labels.contacts, l.contacts || {}); }
    }
    const who = (num, cached) => { const n = norm(num); if (labels.numbers[n]) return labels.numbers[n]; const name = names[n] || cached; return name ? labels.contacts[name] || resolve(name) : null; };
    for (const [i, c] of rows(db, 'SELECT number, date, duration, type, name FROM calls').entries()) {
      const person = who(c.number, c.name);
      if (!person || person === 'Me') continue;
      yield { id: `call:${i}`, kind: 'call', time: toMs(c.date), text: person, data: { type: CALL_TYPES[Number(c.type)], secs: Number(c.duration) || 0 }, ref: ref(C) };
    }
    db.close();

    // stock browser
    const B = 'com.android.browser/db/browser2.db';
    const bdb = open(B);
    for (const [i, r] of rows(bdb, 'SELECT title, url, date FROM history WHERE date > 0').entries()) yield { id: `page:${i}`, kind: 'page', time: toMs(r.date), text: pageName(r.title, r.url), ref: ref(B) };
    for (const [i, r] of rows(bdb, 'SELECT title, url, created FROM bookmarks WHERE folder = 0 AND deleted = 0 AND url IS NOT NULL AND created > 0').entries()) yield { id: `bookmark:${i}`, kind: 'bookmark', time: toMs(r.created), text: pageName(r.title, r.url), links: [String(r.url)], ref: ref(B) };
    bdb.close();

    // Reddit is fun
    const R = 'com.andrewshu.android.reddit/db/browserhistory.db';
    const rdb = open(R);
    for (const [i, r] of rows(rdb, 'SELECT uri, accessed FROM uri_history WHERE accessed > 0').entries()) yield { id: `reddit:${i}`, kind: 'reddit', time: toMs(r.accessed), text: redditLink(String(r.uri)), ref: ref(R) };
    rdb.close();

    // TagTime (random pings asking "what are you doing?"): the answered ones, with their tags; "OFF" is what the
    // app records for a ping that went unanswered. The backup left a journal beside the database, so it's read
    // from a copy (opening it in place would need to write).
    // Databases the backup left a journal beside are read from a copy (opening one in place would need to write)
    const copied = function* (rel, each) {
      if (!fs.existsSync(path.join(apps, rel))) return;
      const tmp = path.join(require('os').tmpdir(), `souldox-${path.basename(rel)}-${process.pid}.db`);
      fs.copyFileSync(path.join(apps, rel), tmp);
      const cdb = new DatabaseSync(tmp);
      try { yield* each(cdb); } finally { cdb.close(); fs.rmSync(tmp, { force: true }); }
    };
    const T = 'bsoule.tagtime/db/timepiedata';
    yield* copied(T, function* (tdb) {
      for (const r of rows(tdb, `SELECT p._id id, p.ping ping, p.notes notes, group_concat(t.tag, ' ') tags FROM pings p
          LEFT JOIN tag_ping tp ON tp.ping_id = p._id LEFT JOIN tags t ON t._id = tp.tag_id GROUP BY p._id`)) {
        const tags = String(r.tags || '').split(' ').filter((t) => t && t !== 'OFF'), notes = String(r.notes || '').trim();
        if (tags.length || notes) yield { id: `tagtime:${r.id}`, kind: 'tagtime', time: toMs(r.ping), text: [tags.map((t) => TAGS[t] || t).join(', '), notes].filter(Boolean).join(' — '), ref: ref(T) };
      }
    });

    // Google Maps: directions asked for (the place, or its street and town; house numbers left out) and searches
    const MD = 'com.google.android.apps.maps/db/da_destination_history', MS = 'com.google.android.apps.maps/db/search_history.db';
    const place = (title, address) => { const a = String(address || '').replace(/^\d+[A-Z]?\s+/, '').replace(/\s+\d{5}(-\d{4})?$/, '').replace(/,\s*[A-Z]{2}$/, ''); return title ? `${title}${a ? ` (${a})` : ''}` : a; };
    yield* copied(MD, function* (mdb) {
      for (const r of rows(mdb, 'SELECT time, dest_title, dest_address FROM destination_history')) {
        const p = place(r.dest_title, r.dest_address);
        if (p) yield { id: `maps-to:${r.time}`, kind: 'directions', time: toMs(r.time), text: p, ref: ref(MD) };
      }
    });
    yield* copied(MS, function* (sdb) {
      for (const r of rows(sdb, 'SELECT _id, data1, displayQuery, timestamp FROM suggestions WHERE timestamp > 0')) {
        const q = String(r.displayQuery || r.data1 || '').replace(/^\d+\s+/, '').replace(/[,\s]*\b\d{5}(-\d{4})?\b/g, '').trim();
        if (q) yield { id: `maps-search:${r._id}`, kind: 'mapsearch', time: toMs(r.timestamp), text: q, ref: ref(MS) };
      }
    });

    // Pandora: the stations made, on the day each was
    const PS = 'com.pandora.android/db/pandora.db';
    yield* copied(PS, function* (pdb) {
      for (const r of rows(pdb, 'SELECT stationId, stationName, dateCreated FROM stations WHERE dateCreated > 0')) {
        yield { id: `pandora:${r.stationId}`, kind: 'station', time: toMs(r.dateCreated), text: String(r.stationName || '').trim(), ref: ref(PS) };
      }
    });
  },

  lines(records, ctx) {
    const SHORT = ctx.config.devices.adbBackup.short || 'phone';
    const of = (k) => records.filter((r) => r.kind === k).sort((a, b) => a.time - b.time);
    const out = [];
    const calls = new Map();
    for (const c of of('call')) {
      const g = calls.get(c.text) || calls.set(c.text, { first: c, talked: 0, seconds: 0, missed: 0 }).get(c.text);
      if (['incoming', 'outgoing'].includes(c.data.type) && c.data.secs > 0) { g.talked++; g.seconds += c.data.secs; } else g.missed++;
    }
    for (const [person, g] of calls) {
      const parts = [];
      if (g.talked) parts.push(`${g.talked} call${g.talked > 1 ? 's' : ''}, ${g.seconds < 60 ? 'under a minute' : `${Math.round(g.seconds / 60)} min`}`);
      if (g.missed) parts.push(`${g.missed} missed or unanswered`);
      out.push({ time: g.first.time, label: `Calls: ${person}`, aside: parts.join('; '), ref: g.first.ref });
    }
    const pages = of('page');
    const shown = capList(tally(pages.map((x) => x.text)), 15);
    if (shown) out.push({ time: pages[0].time, label: `Browser (${SHORT}) history`, aside: `${pages.length} page${pages.length > 1 ? 's' : ''} last visited`, text: shown, ref: pages[0].ref });
    const bm = of('bookmark');
    if (bm.length) out.push({ time: bm[0].time, label: `Bookmarks (synced to the ${SHORT})`, aside: `${bm.length}`, text: capList(tally(bm.map((x) => x.text)), 15), ref: bm[0].ref });
    const rd = of('reddit');
    // the old line had no space after its colon; kept so it still matches
    if (rd.length) out.push({ time: rd[0].time, label: `Reddit is fun (${SHORT})`, aside: `${rd.length} link${rd.length > 1 ? 's' : ''} opened`, after: `:${capList(tally(rd.map((x) => x.text)), 12)}`, ref: rd[0].ref });
    const tt = of('tagtime');
    if (tt.length) {
      const { localStamp } = require('../scripts/lib/local-time');
      const runs = [];   // pings in a row with the same answer: "00:03–06:34 bed (17)"
      for (const x of tt) { const last = runs.at(-1); if (last && last.text === x.text) { last.to = x.time; last.n++; } else runs.push({ text: x.text, from: x.time, to: x.time, n: 1 }); }
      const hm = (ms) => localStamp(ms).time;
      out.push({ label: `TagTime (${SHORT})`, aside: `${tt.length} ping${tt.length > 1 ? 's' : ''} answered`, text: runs.map((r) => (r.n > 1 ? `${hm(r.from)}–${hm(r.to)} ${r.text} (${r.n})` : `${hm(r.from)} ${r.text}`)).join('; '), ref: tt[0].ref });
    }
    const dirs = of('directions');
    if (dirs.length) out.push({ time: dirs[0].time, label: `Google Maps (${SHORT})`, aside: 'directions', text: [...new Set(dirs.map((r) => r.text))].join('; '), ref: dirs[0].ref });
    const ms = of('mapsearch');
    if (ms.length) out.push({ time: ms[0].time, label: `Google Maps (${SHORT})`, aside: 'searched', text: [...new Set(ms.map((r) => `"${r.text}"`))].join(', '), ref: ms[0].ref });
    const st = of('station');
    if (st.length) out.push({ label: `Pandora (${SHORT})`, aside: 'station made', text: [...new Set(st.map((r) => r.text))].join(', '), ref: st[0].ref });
    return out;
  },
};
