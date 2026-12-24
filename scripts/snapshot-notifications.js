#!/usr/bin/env node
// Notifications as Windows keeps them: every pop-up ("toast") an app raises is held in the notification centre's
// own database until it is dismissed or runs out, whether or not Focus assist let it show. This copies that
// database, reads the toasts of the apps you name, and adds the ones not saved before to
// _raw/notifications/pc-YYYY-MM.jsonl (sources/notifications.js makes the day lines). It asks no service anything.
//
// What it is for: the other person's side of conversations whose exports hold only yours (Discord), or come
// rarely (Messenger), and, through Phone Link, the phone's notifications too. It is incoming only, an app raises
// nothing for a chat you are looking at, and long messages come cut to a preview.
//
// Only the apps in config.notifications.apps are read; anything else (sign-in codes, the bank) is never saved:
//   notifications: { apps: [
//     { match: 'Discord', name: 'Discord' },                      // match: part of the app's Windows id, or a RegExp
//     { match: 'messenger.com', name: 'Messenger' },
//     { match: 'Microsoft.YourPhone', name: 'Phone', phone: true },   // Phone Link: named by the phone app that sent it
//   ] }
// A toast lives until it is dismissed, so run this often: scripts/install-upkeep.ps1 -Notifications (every minute).
//
// Usage: node scripts/snapshot-notifications.js [--dry] [--apps]     --apps lists the apps Windows knows, to pick from

const fs = require('fs');
const os = require('os');
const path = require('path');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');

if (process.platform !== 'win32') { console.log('notifications: Windows only'); process.exit(0); }
const SRC = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Notifications');
const OUT = path.join(RAW, 'notifications');
const dry = process.argv.includes('--dry');
const apps = ((config.notifications || {}).apps || []).map((a) => ({ ...a, test: a.match instanceof RegExp ? (s) => a.match.test(s) : (s) => s.toLowerCase().includes(String(a.match).toLowerCase()) }));

// a copy, so the live database is never opened (Windows is writing it): the file, its write-ahead log and index
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souldox-wpn-'));
let db;
try {
  for (const f of ['wpndatabase.db', 'wpndatabase.db-wal', 'wpndatabase.db-shm']) { try { fs.copyFileSync(path.join(SRC, f), path.join(tmp, f)); } catch (e) { if (f === 'wpndatabase.db') throw e; } }
  const { DatabaseSync } = require('node:sqlite');
  db = new DatabaseSync(path.join(tmp, 'wpndatabase.db'));
  const all = (sql) => { const st = db.prepare(sql); st.setReadBigInts(true); return st.all(); };

  if (process.argv.includes('--apps')) {
    for (const h of all('select PrimaryId p from NotificationHandler order by PrimaryId')) console.log(String(h.p));
    process.exitCode = 0;
  } else if (!apps.length) {
    console.log('notifications: no apps named in soul-dox.config.js (notifications.apps); --apps lists what Windows knows');
  } else {
    const fileTime = (t) => new Date(Number(BigInt(t) / 10000n) - 11644473600000);   // 100 ns ticks since 1601
    const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
    const rows = [];
    for (const n of all("select n.Id id, n.ArrivalTime at, n.Payload p, n.Tag tag, n.\"Group\" grp, h.PrimaryId app from Notification n join NotificationHandler h on n.HandlerId = h.RecordId where n.Type = 'toast'")) {
      const id = String(n.app), app = apps.find((a) => a.test(id));
      if (!app || !n.p) continue;
      const xml = Buffer.from(n.p).toString('utf8');
      const texts = [...xml.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)].map((m) => ({ attribution: /placement\s*=\s*["']attribution/i.test(m[1]), text: unxml(m[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() })).filter((t) => t.text);
      const body = texts.filter((t) => !t.attribution).map((t) => t.text);
      if (!body.length || body[0] === 'Soul Dox test') continue;   // the kit's own test notification is not kept
      const when = fileTime(n.at);
      rows.push({ at: when.toISOString(), app: app.name || id, ...(app.phone ? { phone: true } : {}), from: (texts.find((t) => t.attribution) || {}).text || null,
        title: body[0], text: body.slice(1).join('\n'), key: `${id}|${n.at}|${n.tag || ''}|${body.join('|').length}` });
    }
    // what's new: by the app, the moment it arrived, its tag and its length (Windows renumbers its rows)
    const months = new Map();
    const had = (month) => { if (!months.has(month)) { const f = path.join(OUT, `pc-${month}.jsonl`); months.set(month, new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : [])); } return months.get(month); };
    const fresh = rows.filter((r) => !had(r.at.slice(0, 7)).has(r.key)).sort((a, b) => (a.at < b.at ? -1 : 1));
    if (!dry && fresh.length) {
      fs.mkdirSync(OUT, { recursive: true });
      for (const r of fresh) fs.appendFileSync(path.join(OUT, `pc-${r.at.slice(0, 7)}.jsonl`), `${JSON.stringify(r)}\n`);
    }
    const by = {};
    for (const r of fresh) by[r.app] = (by[r.app] || 0) + 1;
    console.log(`notifications: ${rows.length} held by Windows from the apps named; ${fresh.length} new${fresh.length ? ` (${Object.entries(by).map(([a, c]) => `${a} ${c}`).join(', ')})` : ''}${dry ? '; nothing was saved (--dry)' : ''}`);
  }
} catch (e) {
  console.error(`notifications: ${e.message}`);
  process.exitCode = 1;
} finally {
  try { if (db) db.close(); } catch { /* already closed */ }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// The phone's notifications stay in Phone Link's own database only until they are cleared on the phone, so that is
// read at the same pace (saved, not yet read into the store: the daily upkeep run does that)
if (!dry && !process.argv.includes('--apps') && ((config.notifications || {}).phonePackages || []).length) {
  const r = require('child_process').spawnSync(process.execPath, ['--no-warnings', path.join(__dirname, 'snapshot-phone-link.js'), '--no-read'], { encoding: 'utf8' });
  if (r.stdout && /[1-9]\d* new/.test(r.stdout)) process.stdout.write(r.stdout);
}
