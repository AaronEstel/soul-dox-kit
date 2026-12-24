#!/usr/bin/env node
// The phone's texts, and its notifications, as Phone Link keeps them on this computer. Phone Link (Windows' link
// to an Android phone) syncs the phone's recent SMS and MMS, both directions, and the notifications the phone
// shows, into SQLite databases of its own under the app's data folder. This copies those databases and adds what
// isn't saved yet to the archive. It asks no service anything, and the phone needs no cable or export.
//
//   texts          -> _raw/<config.devices.phoneLink || 'old-devices/phone-link'>/sms-ie/messages.ndjson, in the shape
//                     SMS Import / Export writes (lib/android-sms.js reads it like any phone's export; list the folder
//                     first in config.devices.smsExports), with MMS pictures in sms-ie/data/
//   notifications  -> _raw/notifications/phone-YYYY-MM.jsonl, only from the phone apps named in
//                     config.notifications.phonePackages (Android package names, e.g. 'com.facebook.orca')
//
// Phone Link holds about a month of texts, so run it at least that often (upkeep does daily). RCS chats aren't in
// Phone Link's store on most phones, as they aren't in the phone's own SMS store.
//
// Usage: node scripts/snapshot-phone-link.js [--dry] [--no-read] [--packages]   --packages lists the phone apps seen

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');

if (process.platform !== 'win32') { console.log('Phone Link: Windows only'); process.exit(0); }
const dry = process.argv.includes('--dry');
const REL = (config.devices || {}).phoneLink || 'old-devices/phone-link';
const OUT = path.join(RAW, REL, 'sms-ie');
const NDJSON = path.join(OUT, 'messages.ndjson');
const packages = new Set(((config.notifications || {}).phonePackages || []).map(String));

// every phone linked: …\Packages\Microsoft.YourPhone_*\LocalCache\Indexed\<id>\System\Database
function databases() {
  const pk = path.join(process.env.LOCALAPPDATA || '', 'Packages');
  const out = [];
  let apps = []; try { apps = fs.readdirSync(pk).filter((d) => d.startsWith('Microsoft.YourPhone_')); } catch { /* none */ }
  for (const a of apps) {
    const idx = path.join(pk, a, 'LocalCache', 'Indexed');
    let ids = []; try { ids = fs.readdirSync(idx); } catch { /* not set up */ }
    for (const id of ids) { const d = path.join(idx, id, 'System', 'Database'); if (fs.existsSync(path.join(d, 'phone.db'))) out.push(d); }
  }
  return out;
}
const fileTime = (t) => Number(BigInt(t) / 10000n) - 11644473600000;   // 100 ns ticks since 1601 -> ms
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/heic': '.heic', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'audio/amr': '.amr', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg' };

const dbs = databases();
if (!dbs.length) { console.log('Phone Link: not set up on this computer'); process.exit(0); }

const seen = new Set();
if (fs.existsSync(NDJSON)) for (const l of fs.readFileSync(NDJSON, 'utf8').split('\n')) if (l) { const m = JSON.parse(l); if (m._phone_link) seen.add(m._phone_link); }
const notesSeen = new Map();   // month -> keys saved
const noteFile = (month) => path.join(RAW, 'notifications', `phone-${month}.jsonl`);
const hadNote = (month) => { if (!notesSeen.has(month)) notesSeen.set(month, new Set(fs.existsSync(noteFile(month)) ? fs.readFileSync(noteFile(month), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : [])); return notesSeen.get(month); };

const rows = [], media = [], notes = [], seenPackages = new Map();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souldox-phonelink-'));
try {
  const { DatabaseSync } = require('node:sqlite');
  for (const [n, dir] of dbs.entries()) {
    // copies, so the live databases are never opened (Phone Link is writing them)
    const open = (name) => {
      const to = path.join(tmp, `${n}-${name}`);
      try { for (const s of ['', '-wal', '-shm']) { try { fs.copyFileSync(path.join(dir, name + s), to + s); } catch (e) { if (!s) throw e; } } } catch { return null; }
      const db = new DatabaseSync(to);
      return { all: (sql) => { try { const st = db.prepare(sql); st.setReadBigInts(true); return st.all(); } catch { return []; } }, close: () => db.close() };   // a table an older Phone Link lacks: nothing
    };
    const phone = open('phone.db');
    if (phone) {
      for (const m of phone.all('select message_id, from_address, to_address, type, body, timestamp from message')) {
        const id = `${n}:s:${m.message_id}`, type = String(m.type);
        if (seen.has(id) || (type !== '1' && type !== '2')) continue;
        rows.push({ address: type === '2' ? m.to_address || m.from_address : m.from_address, body: m.body || '', type, date: String(fileTime(m.timestamp)), _phone_link: id });
      }
      const parts = new Map();
      for (const p of phone.all('select part_id, message_id, sequence_num, content_type, text, name, blob from mms_part order by message_id, sequence_num')) (parts.get(String(p.message_id)) || parts.set(String(p.message_id), []).get(String(p.message_id))).push(p);
      for (const m of phone.all('select message_id, type, timestamp, from_address, to_addresses from mms')) {
        const id = `${n}:m:${m.message_id}`, box = String(m.type);
        if (seen.has(id) || (box !== '1' && box !== '2')) continue;
        const ps = (parts.get(String(m.message_id)) || []).map((p) => {
          const part = { ct: p.content_type || '', ...(p.text ? { text: p.text } : {}) };
          if (p.blob && p.blob.length && !/^(text\/plain|application\/smil)/.test(part.ct)) {
            const name = `pl${n}-${p.part_id}${EXT[part.ct] || path.extname(p.name || '') || ''}`;
            part._data = name;
            media.push({ name, blob: p.blob });
          }
          return part;
        });
        rows.push({ msg_box: box, date: String(Math.round(fileTime(m.timestamp) / 1000)), __sender_address: { address: m.from_address || '' },
          __recipient_addresses: String(m.to_addresses || '').split(/[;,]\s*/).filter(Boolean).map((address) => ({ address })), __parts: ps, _phone_link: id });
      }
      phone.close();
    }
    const nd = open('notifications.db');
    if (nd) {
      for (const r of nd.all('select notification_id, package_name, json, post_time from notifications')) {
        const pkg = String(r.package_name || '');
        seenPackages.set(pkg, (seenPackages.get(pkg) || 0) + 1);
        if (!packages.has(pkg)) continue;
        const at = new Date(Number(r.post_time) > 1e16 ? fileTime(r.post_time) : Number(r.post_time)).toISOString();
        const key = `${pkg}|${r.post_time}|${r.notification_id}`;
        if (hadNote(at.slice(0, 7)).has(key)) continue;
        hadNote(at.slice(0, 7)).add(key);
        notes.push({ at, package: pkg, json: typeof r.json === 'string' ? r.json : Buffer.from(r.json || '').toString('utf8'), key });
      }
      nd.close();
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (process.argv.includes('--packages')) {
  for (const [p, c] of [...seenPackages].sort((a, b) => b[1] - a[1])) console.log(`${String(c).padStart(5)}  ${p}${packages.has(p) ? '   (saved)' : ''}`);
  if (!seenPackages.size) console.log('Phone Link holds no notifications: on the phone, allow Link to Windows to read notifications');
  process.exit(0);
}
const summary = `Phone Link: ${rows.length} new texts (${rows.filter((r) => r.__parts).length} with pictures or to groups), ${notes.length} new notifications from the apps named${seenPackages.size ? '' : ' (it holds no notifications yet)'}`;
if (dry) { console.log(`${summary}; nothing was saved (--dry)`); process.exit(0); }
if (rows.length) {
  fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
  for (const f of media) if (!fs.existsSync(path.join(OUT, 'data', f.name))) fs.writeFileSync(path.join(OUT, 'data', f.name), f.blob);
  fs.appendFileSync(NDJSON, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
}
if (notes.length) {
  fs.mkdirSync(path.join(RAW, 'notifications'), { recursive: true });
  for (const r of notes) fs.appendFileSync(noteFile(r.at.slice(0, 7)), `${JSON.stringify(r)}\n`);
}
console.log(summary);
if ((rows.length || notes.length) && !process.argv.includes('--no-read')) {
  if (rows.length) spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'texts'], { stdio: 'inherit' });
  if (notes.length) spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'notifications'], { stdio: 'inherit' });
}
