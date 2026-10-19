#!/usr/bin/env node
// Add what survived in an old Android phone's full `adb backup` to the daily timeline. Unpack the backup
// (adb backup -> .ab -> tar) so each app's files sit under _raw/<dir>/extracted/apps/<package>/, and describe
// the phone in config.devices.adbBackup: { dir: 'old-devices/old-phone', short: 'Old phone' (used in line
// labels), contactDirs: ['old-devices/newer-phone'] (SMS Import/Export folders whose contacts and
// names.json also name the numbers) }.
//   - Calls (contacts2.db `calls`, which keeps the last 500): "**Calls: Name**" per person per day, the
//     same format as parse-android-sms.js. Numbers resolve through the phone's contacts, the call log's
//     cached names, the contactDirs' contacts and names.json, then meta/aliases.json. Unknown numbers are
//     left out.
//   - Stock browser (browser2.db): history keeps one row per page with its LAST visit, so a day's line
//     lists pages last visited that day. Bookmarks go by the day they were made; the stock browser synced
//     them with Chrome through the Google account, so some may predate the phone.
//   - Reddit is fun (browserhistory.db `uri_history`): links opened from the app.
// Times are UTC and lines are filed by UTC day, like the other parsers. Texts aren't in an adb backup (the
// telephony provider refuses backup); an SMS app's own backup is the way to get them
// (scripts/convert-gosms-backup.js handles GO SMS Pro's).
//
// Usage: node --experimental-sqlite scripts/parse-adb-backup.js [--dry]

const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const { DatabaseSync } = require('node:sqlite');
const { aliasResolver, norm, CALL_TYPES } = require('./lib/android-sms');
const { insertDaily, findRaw } = require('./lib/daily-insert');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');

const dry = process.argv.includes('--dry');
const RAW = findRaw();
const ADB = config.devices.adbBackup;
if (!ADB || !ADB.dir) { console.log('Set config.devices.adbBackup in soul-dox.config.js first.'); process.exit(0); }
const DEV = ADB.dir;
const SHORT = ADB.short || 'phone';
const APPS = path.join(RAW, DEV, 'extracted', 'apps');
const src = rel => `_raw/${DEV}/extracted/apps/${rel}`;
const open = rel => new DatabaseSync(path.join(APPS, rel), { readOnly: true });
const rows = (db, sql) => { const s = db.prepare(sql); s.setReadBigInts(true); return s.all(); };
const toMs = v => { let n = Number(v); if (!n) return 0; if (n < 1e11) n *= 1000; else if (n > 1e14) n = Math.floor(n / 1000); return n; };
const day = ms => new Date(ms).toISOString().slice(0, 10);
const utc = ms => new Date(ms).toISOString().slice(11, 16);
const JUNK = /^(google\.com: (search|url)|Webpage not available|Redirecting\.*|Categories|Contact|Search settings - Search Help|Message From Your SMS Contact)$/;
const tally = items => { const n = {}; for (const x of items.filter(x => x && !JUNK.test(x))) n[x] = (n[x] || 0) + 1; return Object.entries(n).map(([k, c]) => c > 1 ? `${k} (${c})` : k); };
const capList = (items, max) => { const u = [...new Set(items.filter(Boolean))]; return u.slice(0, max).join('; ') + (u.length > max ? `; and ${u.length - max} more` : ''); };
function pageName(title, url) {
  if (title && title.trim() && !/^https?:\/\//.test(title.trim())) return title.replace(/\s+/g, ' ').trim().slice(0, 90);
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m|i)\./, '');
    let seg = u.pathname.split('/').filter(Boolean).pop() || '';
    try { seg = decodeURIComponent(seg); } catch (e) {}
    seg = seg.replace(/\.(html?|aspx?|php)$/i, '').replace(/[_+-]/g, ' ').trim();
    return seg && seg.length > 2 && !/^\d+$/.test(seg) ? `${host}: ${seg.slice(0, 60)}` : host;
  } catch (e) { return ''; }
}

const byDay = {};
const push = (ms, line) => (byDay[day(ms)] ||= []).push({ ms, line: redactDeadnames(maskPII(line)) });
const counts = {};

// ── Calls ───────────────────────────────────────────────────────────────
{
  const db = open('com.android.providers.contacts/db/contacts2.db');
  const resolve = aliasResolver();
  const names = {};
  for (const r of rows(db, `SELECT d.data1 num, rc.display_name name FROM data d JOIN raw_contacts rc ON rc._id = d.raw_contact_id
      JOIN mimetypes m ON m._id = d.mimetype_id WHERE m.mimetype = 'vnd.android.cursor.item/phone_v2' AND rc.deleted = 0`))
    if (r.num && r.name) names[norm(r.num)] ||= r.name;
  const labels = { numbers: {}, contacts: {} };
  for (const rel of ADB.contactDirs || []) {
    const other = path.join(RAW, rel);
    if (!fs.existsSync(other)) continue;
    const otherContacts = fs.readdirSync(other).filter(f => /^contacts-.*\.json$/.test(f)).sort().pop();
    for (const c of otherContacts ? JSON.parse(fs.readFileSync(path.join(other, otherContacts), 'utf8')) : [])
      for (const r of c.raw_contacts || []) for (const d of r.contacts_data || [])
        if (d.mimetype === 'vnd.android.cursor.item/phone_v2' && d.data1 && c.display_name !== 'Me') names[norm(d.data1)] ||= c.display_name;
    if (fs.existsSync(path.join(other, 'names.json'))) {
      const l = JSON.parse(fs.readFileSync(path.join(other, 'names.json'), 'utf8'));
      Object.assign(labels.numbers, l.numbers || {});
      Object.assign(labels.contacts, l.contacts || {});
    }
  }
  const who = (num, cached) => {
    const n = norm(num);
    if (labels.numbers && labels.numbers[n]) return labels.numbers[n];
    const name = names[n] || cached;
    return name ? ((labels.contacts && labels.contacts[name]) || resolve(name)) : null;
  };
  const calls = {};
  let skipped = 0;
  for (const c of rows(db, 'SELECT number, date, duration, type, name FROM calls')) {
    const person = who(c.number, c.name);
    if (!person || person === 'Me') { skipped++; continue; }
    const ms = toMs(c.date), type = CALL_TYPES[Number(c.type)], secs = Number(c.duration) || 0;
    const g = (calls[`${day(ms)}|${person}`] ||= { person, first: ms, talked: 0, seconds: 0, missed: 0 });
    if (ms < g.first) g.first = ms;
    if (['incoming', 'outgoing'].includes(type) && secs > 0) { g.talked++; g.seconds += secs; } else g.missed++;
  }
  for (const g of Object.values(calls)) {
    const parts = [];
    if (g.talked) parts.push(`${g.talked} call${g.talked > 1 ? 's' : ''}, ${g.seconds < 60 ? 'under a minute' : `${Math.round(g.seconds / 60)} min`}`);
    if (g.missed) parts.push(`${g.missed} missed or unanswered`);
    push(g.first, `- [${utc(g.first)}] **Calls: ${g.person}** (${parts.join('; ')}) — *Source: ${src('com.android.providers.contacts/db/contacts2.db')}*`);
  }
  counts.calls = `${Object.keys(calls).length} person-days (${skipped} calls from unknown numbers or the owner's own left out)`;
}

// ── Stock browser ───────────────────────────────────────────────────────
{
  const db = open('com.android.browser/db/browser2.db');
  const hist = {};
  for (const r of rows(db, 'SELECT title, url, date FROM history WHERE date > 0')) {
    const ms = toMs(r.date);
    (hist[day(ms)] ||= []).push({ ms, name: pageName(r.title, r.url) });
  }
  for (const xs of Object.values(hist)) {
    xs.sort((a, b) => a.ms - b.ms);
    const pages = capList(tally(xs.map(x => x.name)), 15);
    if (pages) push(xs[0].ms, `- [${utc(xs[0].ms)}] **Browser (${SHORT}) history** (${xs.length} page${xs.length > 1 ? 's' : ''} last visited): ${pages} — *Source: ${src('com.android.browser/db/browser2.db')}*`);
  }
  const bm = {};
  for (const r of rows(db, 'SELECT title, url, created FROM bookmarks WHERE folder = 0 AND deleted = 0 AND url IS NOT NULL AND created > 0')) {
    const ms = toMs(r.created);
    (bm[day(ms)] ||= []).push({ ms, name: pageName(r.title, r.url) });
  }
  for (const xs of Object.values(bm)) {
    xs.sort((a, b) => a.ms - b.ms);
    push(xs[0].ms, `- [${utc(xs[0].ms)}] **Bookmarks (synced to the ${SHORT})** (${xs.length}): ${capList(tally(xs.map(x => x.name)), 15)} — *Source: ${src('com.android.browser/db/browser2.db')}*`);
  }
  counts.browser = `${Object.keys(hist).length} history days, ${Object.keys(bm).length} bookmark days`;
}

// ── Reddit is fun ───────────────────────────────────────────────────────
{
  const db = open('com.andrewshu.android.reddit/db/browserhistory.db');
  const describe = (uri) => {
    try {
      const u = new URL(uri);
      const m = u.pathname.match(/^\/r\/([^/]+)(?:\/comments\/[^/]+\/([^/]+))?/i);
      if (m) return m[2] ? `r/${m[1]}: ${m[2].replace(/_/g, ' ').slice(0, 70)}` : `r/${m[1]}`;
      return u.hostname.replace(/^(www|m|i)\./, '');
    } catch (e) { return ''; }
  };
  const red = {};
  for (const r of rows(db, 'SELECT uri, accessed FROM uri_history WHERE accessed > 0')) {
    const ms = toMs(r.accessed);
    (red[day(ms)] ||= []).push({ ms, name: describe(String(r.uri)) });
  }
  for (const xs of Object.values(red)) {
    xs.sort((a, b) => a.ms - b.ms);
    push(xs[0].ms, `- [${utc(xs[0].ms)}] **Reddit is fun (${SHORT})** (${xs.length} link${xs.length > 1 ? 's' : ''} opened):${capList(tally(xs.map(x => x.name)), 12)} — *Source: ${src('com.andrewshu.android.reddit/db/browserhistory.db')}*`);
  }
  counts.reddit = `${Object.keys(red).length} days`;
}

if (dry) for (const [d, xs] of Object.entries(byDay).sort()) for (const e of xs) console.log(d, e.line);
const r = insertDaily(byDay, { dry });
console.log(JSON.stringify(counts));
console.log(`${dry ? '[dry] ' : ''}${r.added} lines: ${r.created} new day files, ${r.updated} updated`);
