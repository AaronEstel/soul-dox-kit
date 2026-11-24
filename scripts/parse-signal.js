#!/usr/bin/env node
// Signal, from the Android app's local backup in its folder format (Settings → Backups → On-device backups; the
// folder SignalBackups/ holds signal-backup-<time>/ with `main`, `metadata` and `files`, and files/ with the media),
// copied into _raw/signal/. The backup is encrypted with the 64-character recovery key the app shows when backups
// are turned on: put it in the data repo's .env as SIGNAL_KEY (spaces between its groups are fine).
//
// This opens the newest backup and saves _raw/signal/messages.json: each chat with its name and its messages (who,
// when, text, reactions). Phone numbers, account ids and keys are not written. Then it runs the plugin.
//
// How the backup is sealed (Signal's backup format, version 1):
//   backup key      = HKDF-SHA256(the recovery key as text, info "20240801_SIGNAL_BACKUP_KEY", 32 bytes)
//   metadata        = protobuf { 1: version, 2: { 1: iv (12 bytes), 2: the backup id, AES-256-CTR under
//                     HKDF(backup key, "20241011_SIGNAL_LOCAL_BACKUP_METADATA_KEY") with the iv and a zero counter } }
//   main            = iv (16) | AES-256-CBC(gzip(frames)) | HMAC-SHA256 over what precedes it; the two keys are
//                     HKDF(backup key, "20241007_SIGNAL_BACKUP_ENCRYPT_MESSAGE_BACKUP:" + backup id, 64 bytes):
//                     the HMAC key, then the AES key
//   frames          = length-prefixed protobufs: BackupInfo, then Frames (1 account, 2 recipient, 3 chat, 4 chat item)
// The frames are read by field number, without the schema, so a field this doesn't know is skipped.
//
// Usage: node scripts/parse-signal.js [--dry|--check]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { RAW, DATA } = require('./lib/paths');

const DIR = path.join(RAW, 'signal');
const OUT = path.join(DIR, 'messages.json');

function key() {
  if (process.env.SIGNAL_KEY) return process.env.SIGNAL_KEY;
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    const f = path.join(dir, '.env');
    if (fs.existsSync(f)) {
      const m = fs.readFileSync(f, 'utf8').match(/^\s*SIGNAL_KEY\s*=\s*(.*?)\s*$/m);
      if (m) return m[1].replace(/^["']|["']$/g, '');
    }
    dir = path.dirname(dir);
  }
  return null;
}
// the newest signal-backup-* folder anywhere under _raw/signal
function newest() {
  const found = [];
  (function walk(d, depth) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      if (/^signal-backup-/.test(e.name) && fs.existsSync(path.join(p, 'main')) && fs.existsSync(path.join(p, 'metadata'))) found.push(p);
      else if (depth < 3) walk(p, depth + 1);
    }
  })(DIR, 0);
  return found.sort((a, b) => path.basename(a).localeCompare(path.basename(b))).pop() || null;
}

// ── protobuf, by field number ──
function varint(b, i) { let v = 0n, s = 0n; for (;;) { const x = b[i++]; if (x === undefined) throw new Error('cut short'); v |= BigInt(x & 0x7f) << s; if (!(x & 0x80)) break; s += 7n; } return [v, i]; }
function fields(b) {
  const out = [];
  let i = 0;
  while (i < b.length) {
    let k; [k, i] = varint(b, i);
    const f = Number(k >> 3n), w = Number(k & 7n);
    if (w === 0) { let v; [v, i] = varint(b, i); out.push([f, v]); }
    else if (w === 2) { let n; [n, i] = varint(b, i); out.push([f, b.subarray(i, i + Number(n))]); i += Number(n); }
    else if (w === 1) { out.push([f, b.readBigUInt64LE(i)]); i += 8; }
    else if (w === 5) { out.push([f, b.readUInt32LE(i)]); i += 4; }
    else throw new Error(`wire type ${w}`);
  }
  return out;
}
const get = (fs_, n) => { const hit = fs_.find(([f]) => f === n); return hit ? hit[1] : null; };
const all = (fs_, n) => fs_.filter(([f]) => f === n).map(([, v]) => v);
const sub = (fs_, n) => { const v = get(fs_, n); return Buffer.isBuffer(v) ? fields(v) : null; };
const str = (fs_, n) => { const v = get(fs_, n); return Buffer.isBuffer(v) ? v.toString('utf8') : ''; };
const num = (fs_, n) => { const v = get(fs_, n); return typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : null; };

function open(dir, secret) {
  const hkdf = (ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), info, len));
  const backupKey = hkdf(Buffer.from(secret.replace(/[\s-]/g, '').toLowerCase(), 'utf8'), Buffer.from('20240801_SIGNAL_BACKUP_KEY'), 32);
  const sealed = sub(fields(fs.readFileSync(path.join(dir, 'metadata'))), 2);
  const iv = get(sealed, 1), encId = get(sealed, 2);
  const ctr = crypto.createDecipheriv('aes-256-ctr', hkdf(backupKey, Buffer.from('20241011_SIGNAL_LOCAL_BACKUP_METADATA_KEY'), 32), Buffer.concat([iv, Buffer.alloc(16 - iv.length)]));
  const backupId = Buffer.concat([ctr.update(encId), ctr.final()]);
  const keys = hkdf(backupKey, Buffer.concat([Buffer.from('20241007_SIGNAL_BACKUP_ENCRYPT_MESSAGE_BACKUP:'), backupId]), 64);
  const main = fs.readFileSync(path.join(dir, 'main'));
  const body = main.subarray(0, main.length - 32);
  if (!crypto.createHmac('sha256', keys.subarray(0, 32)).update(body).digest().equals(main.subarray(main.length - 32))) return null;
  const cbc = crypto.createDecipheriv('aes-256-cbc', keys.subarray(32), body.subarray(0, 16));
  return zlib.gunzipSync(Buffer.concat([cbc.update(body.subarray(16)), cbc.final()]));
}

function read(plain) {
  const people = new Map(), chats = new Map(), items = [];
  let i = 0, first = true, made = null;
  while (i < plain.length) {
    let n; [n, i] = varint(plain, i);
    const frame = fields(plain.subarray(i, i + Number(n)));
    i += Number(n);
    if (first) { first = false; made = num(frame, 2); continue; }   // BackupInfo
    const r = sub(frame, 2), c = sub(frame, 3), m = sub(frame, 4);
    if (r) {
      const id = num(r, 1), contact = sub(r, 2), group = sub(r, 3);
      if (get(r, 6) != null) people.set(id, { self: true });
      // the name in the phone's contacts (18, 19), else the person's own profile name (11, 12), else their username (3)
      else if (contact) people.set(id, { name: [str(contact, 18), str(contact, 19)].filter(Boolean).join(' ') || [str(contact, 11), str(contact, 12)].filter(Boolean).join(' ') || str(contact, 3) || null });
      else if (group) { const snap = sub(group, 5), title = snap && sub(snap, 2); people.set(id, { group: true, name: (title && str(title, 1)) || 'a group' }); }
      else people.set(id, { name: get(r, 5) != null ? 'Signal' : null, service: true });
    } else if (c) chats.set(num(c, 1), num(c, 2));
    else if (m) {
      const std = sub(m, 11);
      const text = std && sub(std, 2) ? str(sub(std, 2), 1) : '';
      const attachments = std ? all(std, 3).length : 0;
      const reactions = std ? all(std, 6).map((x) => { const f = fields(x); return { emoji: str(f, 1), by: num(f, 2) }; }) : [];
      if (!std) continue;   // a group change, a profile change, an expiry-timer change
      items.push({ chat: num(m, 1), author: num(m, 2), time: num(m, 3), outgoing: get(m, 9) != null, text, attachments, reactions });
    }
  }
  return { made, people, chats, items };
}

function main() {
  const dir = fs.existsSync(DIR) && newest();
  if (!dir) { console.log(`no signal-backup-* folder with main and metadata under ${DIR}`); return; }
  const secret = key();
  if (!secret) { console.error('SIGNAL_KEY missing from .env (the 64-character recovery key Signal shows when on-device backups are turned on)'); process.exit(1); }
  const plain = open(dir, secret);
  if (!plain) { console.error(`the key in SIGNAL_KEY does not open ${path.basename(dir)} (or the backup is in a newer format)`); process.exit(1); }
  const { made, people, chats, items } = read(plain);
  const name = (id) => { const p = people.get(id) || {}; return p.self ? null : p.name || 'a Signal contact'; };
  const out = { backup: path.relative(RAW, dir).replace(/\\/g, '/'), made: made ? new Date(made).toISOString() : null, chats: [] };
  const by = new Map();
  for (const m of items) (by.get(m.chat) || by.set(m.chat, []).get(m.chat)).push(m);
  for (const [chat, ms] of by) {
    const who = people.get(chats.get(chat)) || {};
    out.chats.push({
      id: chat, name: who.self ? 'Note to Self' : who.name || 'a Signal contact', group: Boolean(who.group),
      messages: ms.sort((a, b) => a.time - b.time).map((m) => ({
        time: m.time, mine: m.outgoing || Boolean((people.get(m.author) || {}).self), from: name(m.author), text: m.text,
        ...(m.attachments ? { attachments: m.attachments } : {}),
        ...(m.reactions.length ? { reactions: m.reactions.map((r) => `${r.emoji} ${name(r.by) || 'me'}`) } : {}),
      })),
    });
  }
  const count = out.chats.reduce((n, c) => n + c.messages.length, 0);
  console.log(`${path.basename(dir)}: ${count} messages in ${out.chats.length} chats (${people.size} contacts and groups)`);
  if (process.argv.includes('--dry') || process.argv.includes('--check')) return;
  fs.writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
  require('./run-source').run('signal', {});
}
main();
