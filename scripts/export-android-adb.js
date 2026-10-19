#!/usr/bin/env node
// Exports an Android phone's texts, picture/group messages, call log and contacts over adb, using the
// `content` command (Android 4.1+; no app install, no root). Output matches what SMS Import/Export writes,
// so scripts/lib/android-sms.js reads it the same way:
//   <outdir>/sms-ie/messages.ndjson   SMS rows {address, body, type, date (ms)} and MMS rows {date (s),
//                                     msg_box, __sender_address, __recipient_addresses, __parts [{ct, text, _id}]}
//   <outdir>/calls-<date>.json         [{number, date, duration, type, name}]
//   <outdir>/contacts-<date>.json      [{display_name, raw_contacts: [{contacts_data: [{mimetype, data1}]}]}]
// MMS attachments (images, video, audio) are saved with --attachments to sms-ie/data/<part id>.<ext>;
// --attachments-only fetches them for an existing export without querying everything again.
// Phone numbers and message text stay in _raw; nothing here is printed except counts.
//
// Usage: node scripts/export-android-adb.js <serial> <outdir> [--attachments | --attachments-only]

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ADB = path.join(process.env.LOCALAPPDATA || '', 'Android', 'platform-tools', 'adb.exe');
const [serial, outDir] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const wantAttachments = process.argv.includes('--attachments');
if (!serial || !outDir) { console.error('Usage: node scripts/export-android-adb.js <serial> <outdir> [--attachments]'); process.exit(1); }
const today = new Date().toISOString().slice(0, 10);

const shell = cmd => execFileSync(ADB, ['-s', serial, 'shell', cmd], { maxBuffer: 1 << 30 }).toString('utf8');

// `content query` prints "Row: N k1=v1, k2=v2, ..." with values unescaped. Columns are requested in a fixed
// order with any free-text column last, so each row splits on ", <next key>=" and the last value runs to the
// end of the row, newlines included.
function query(uri, cols, where) {
  const out = shell(`content query --uri ${uri} --projection ${cols.join(':')}${where ? ` --where "${where}"` : ''}`);
  if (/^No result found/m.test(out)) return [];
  const rows = [];
  for (const chunk of out.split(/\r?\n(?=Row: \d+ )/)) {
    const m = chunk.match(/^Row: \d+ ([\s\S]*)$/);
    if (!m) continue;
    let rest = m[1].replace(/\r?\n$/, '');
    const row = {};
    for (let i = 0; i < cols.length; i++) {
      const key = cols[i] + '=';
      if (!rest.startsWith(key)) break;
      rest = rest.slice(key.length);
      let val;
      if (i === cols.length - 1) val = rest;
      else {
        const at = rest.indexOf(`, ${cols[i + 1]}=`);
        val = at < 0 ? rest : rest.slice(0, at);
        rest = at < 0 ? '' : rest.slice(at + 2);
      }
      row[cols[i]] = val === 'NULL' ? null : val;
    }
    rows.push(row);
  }
  return rows;
}

fs.mkdirSync(path.join(outDir, 'sms-ie', 'data'), { recursive: true });

const extOf = ct => ({
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/heic': 'heic', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'audio/amr': 'amr', 'audio/mp4': 'm4a', 'text/x-vcard': 'vcf', 'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
}[String(ct).toLowerCase()] || 'bin');
function fetchPart(p) {
  if (!p || /^text\//.test(p.ct) || p.ct === 'application/smil') return 0;
  const dest = path.join(outDir, 'sms-ie', 'data', `${p._id}.${extOf(p.ct)}`);
  if (fs.existsSync(dest)) return 0;
  const r = spawnSync(ADB, ['-s', serial, 'exec-out', 'content', 'read', '--uri', `content://mms/part/${p._id}`], { maxBuffer: 1 << 28 });
  if (r.status === 0 && r.stdout.length) { fs.writeFileSync(dest, r.stdout); return 1; }
  return 0;
}

if (process.argv.includes('--attachments-only')) {
  let saved = 0, parts = 0;
  for (const line of fs.readFileSync(path.join(outDir, 'sms-ie', 'messages.ndjson'), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    for (const p of m.__parts || []) { parts++; saved += fetchPart(p); }
  }
  console.log(`${saved} attachments saved (of ${parts} message parts)`);
  process.exit(0);
}

// SMS
const sms = query('content://sms', ['_id', 'date', 'type', 'thread_id', 'read', 'address', 'body']);

// MMS: messages, then addresses and parts in bulk (one query each over all messages)
const mms = query('content://mms', ['_id', 'date', 'msg_box', 'thread_id', 'm_type', 'sub']);
const addrs = {};
// per-message address tables have no bulk URI, so loop on the phone in one shell call
const ids = mms.map(m => m._id).filter(Boolean);
for (let i = 0; i < ids.length; i += 200) {
  const script = ids.slice(i, i + 200).map(id => `echo "@@${id}"; content query --uri content://mms/${id}/addr --projection type:address`).join('; ');
  const out = shell(script);
  let cur = null;
  for (const line of out.split(/\r?\n/)) {
    const h = line.match(/^@@(\d+)$/);
    if (h) { cur = h[1]; addrs[cur] = []; continue; }
    const r = line.match(/^Row: \d+ type=(\d+), address=(.*)$/);
    if (r && cur) addrs[cur].push({ type: +r[1], address: r[2] });
  }
}
const parts = {};
for (const p of query('content://mms/part', ['_id', 'mid', 'ct', 'name', 'text'])) (parts[p.mid] ||= []).push(p);

const lines = [];
for (const s of sms) lines.push(JSON.stringify({ _id: s._id, thread_id: s.thread_id, address: s.address, date: s.date, type: s.type, read: s.read, body: s.body }));
let saved = 0;
for (const m of mms) {
  const a = addrs[m._id] || [];
  const from = a.find(x => x.type === 137);
  const to = a.filter(x => x.type === 151 || x.type === 130);
  const ps = (parts[m._id] || []).filter(p => p.ct !== 'application/smil');
  if (wantAttachments) for (const p of ps) saved += fetchPart(p);
  lines.push(JSON.stringify({
    _id: m._id, thread_id: m.thread_id, date: m.date, msg_box: m.msg_box, sub: m.sub,
    __sender_address: from ? { address: from.address } : null,
    __recipient_addresses: to.map(x => ({ address: x.address })),
    __parts: ps.map(p => ({ _id: p._id, ct: p.ct, name: p.name, text: p.text })),
  }));
}
fs.writeFileSync(path.join(outDir, 'sms-ie', 'messages.ndjson'), lines.join('\n') + '\n');

const calls = query('content://call_log/calls', ['_id', 'date', 'duration', 'type', 'number', 'name']);
fs.writeFileSync(path.join(outDir, `calls-${today}.json`), JSON.stringify(calls, null, 1));

const data = query('content://com.android.contacts/data', ['raw_contact_id', 'mimetype', 'data1', 'display_name']);
const byContact = {};
for (const d of data) {
  if (!/phone_v2|email_v2|organization|nickname|note/.test(d.mimetype || '')) continue;
  const c = (byContact[d.raw_contact_id] ||= { display_name: d.display_name, raw_contacts: [{ contacts_data: [] }] });
  c.raw_contacts[0].contacts_data.push({ mimetype: d.mimetype, data1: d.data1 });
}
fs.writeFileSync(path.join(outDir, `contacts-${today}.json`), JSON.stringify(Object.values(byContact), null, 1));

const years = {};
for (const s of sms) { const y = new Date(+s.date).getFullYear(); years[y] = (years[y] || 0) + 1; }
console.log(`${sms.length} SMS (by year ${JSON.stringify(years)}), ${mms.length} MMS${wantAttachments ? ` (${saved} attachments saved)` : ''}, ${calls.length} calls, ${Object.keys(byContact).length} contacts`);
