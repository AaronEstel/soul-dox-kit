// Texts and calls from Android phones exported with SMS Import / Export (github.com/tmo1/sms-ie), on the
// phone or over adb with scripts/export-android-adb.js, to _raw/<folder>/: messages-*.zip (unzipped to
// sms-ie/: messages.ndjson plus MMS attachments in data/), calls-*.json and contacts-*.json. The folders
// are listed in config.devices.smsExports, newest phone first: [{ rel: 'old-devices/pixel-6' },
// { rel: 'old-devices/old-phone', since: Date.UTC(2017, 9, 27, 7) }]. `since` skips everything before a
// handover, for a phone that belonged to someone else first; their part stays in _raw unread.
//
// SMS rows have address, body and type (1 received, 2 sent), with dates in milliseconds. MMS rows have
// __sender_address, __recipient_addresses and __parts (text parts carry the text) and msg_box (1 received,
// 2 sent), with dates in seconds. Drafts and failed sends are skipped.
//
// Names come from the phones' contacts (and the export's __display_name for numbers no longer in them),
// resolved to dossier names through meta/aliases.json: a full name may match any platform's alias, a
// first name only the "Phone contacts" aliases, so a first name can't land on the wrong person. names.json
// in a phone's folder labels numbers that have no contact ("numbers") and tidies non-dossier contact names
// ("contacts"). The owner's own number is the contact "Me". Numbers are identifiers and stay in _raw.
// Google Messages' RCS chats live outside Android's message store, so any RCS conversations are missing.
//
// A phone's message store usually carries over from the previous phone, so the same message turns up in
// several exports: a message already seen (same time, direction, number and opening text) is skipped.
// Contacts and names.json labels from every phone apply.

const fs = require('fs');
const path = require('path');
const { DATA } = require('./paths');
const config = require('./config');
const OWNER = config.owner.name;

const DIRS = config.devices.smsExports;
const PHONE_PLATFORM = /^Phone contacts/;
const CALL_TYPES = { 1: 'incoming', 2: 'outgoing', 3: 'missed', 4: 'voicemail', 5: 'rejected', 6: 'blocked', 7: 'answered elsewhere' };

const norm = a => { const d = String(a || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : d; };
const latest = (dir, re) => fs.readdirSync(dir).filter(f => re.test(f)).sort().pop();

function aliasResolver() {
  const file = path.join(DATA, 'meta/aliases.json');
  const phone = new Map(), any = new Map();
  for (const e of Object.values(JSON.parse(fs.readFileSync(file, 'utf8')))) {
    for (const n of [e.canonical, ...(e.aliases || []).map(a => a.name)]) {
      const k = String(n).toLowerCase();
      (any.get(k) || any.set(k, new Set()).get(k)).add(e.canonical);
    }
    for (const a of e.aliases || []) if (PHONE_PLATFORM.test(a.platform || '')) phone.set(a.name.toLowerCase(), e.canonical);
  }
  return name => {
    const k = name.toLowerCase();
    if (phone.has(k)) return phone.get(k);
    const hits = any.get(k);
    return name.includes(' ') && hits && hits.size === 1 ? [...hits][0] : name;
  };
}

let ctx;
function context(RAW) {
  if (ctx && ctx.RAW === RAW) return ctx;
  const dirs = DIRS.map(d => ({ ...d, dir: path.join(RAW, d.rel) })).filter(d => fs.existsSync(path.join(d.dir, 'sms-ie', 'messages.ndjson')));
  if (!dirs.length) return (ctx = { RAW, dirs: [] });
  const labels = { numbers: {}, contacts: {} };
  for (const { dir } of dirs) if (fs.existsSync(path.join(dir, 'names.json'))) {
    const l = JSON.parse(fs.readFileSync(path.join(dir, 'names.json'), 'utf8'));
    Object.assign(labels.numbers, l.numbers || {});
    Object.assign(labels.contacts, l.contacts || {});
  }
  const resolve = aliasResolver();
  const contactName = {};
  const mine = new Set();
  for (const { dir } of dirs) {
    const contactsFile = latest(dir, /^contacts-.*\.json$/);
    for (const c of contactsFile ? JSON.parse(fs.readFileSync(path.join(dir, contactsFile), 'utf8')) : [])
      for (const r of c.raw_contacts || []) for (const d of r.contacts_data || []) {
        if (d.mimetype !== 'vnd.android.cursor.item/phone_v2' || !d.data1) continue;
        if (c.display_name === 'Me') mine.add(norm(d.data1));
        else if (/[a-z]/i.test(c.display_name || '')) contactName[norm(d.data1)] ||= c.display_name; // a contact saved as its own number is no name
      }
  }
  const label = (address, displayName) => {
    const n = norm(address);
    if (!n) return null;
    if (mine.has(n)) return OWNER;
    if (labels.numbers && labels.numbers[n]) return labels.numbers[n];
    const name = contactName[n] || (/spam|scam/i.test(displayName || '') ? null : displayName);
    if (name) return (labels.contacts && labels.contacts[name]) || resolve(name);
    if (!/^\d+$/.test(n) || /@/.test(String(address))) return 'an unknown sender';
    return n.length < 7 ? 'a short code' : 'an unknown number';
  };
  return (ctx = { RAW, dirs, label, mine });
}

const KNOWN = l => l && !/^(an unknown|a short code)/.test(l);

// the same message on two phones: same second, direction, number (or MMS box) and opening text
const messageKey = m => m.__parts
  ? `M|${m.date}|${m.msg_box}|${m.__parts.filter(p => p.ct === 'text/plain' && p.text).map(p => p.text).join('').slice(0, 40)}`
  : `S|${Math.round(+m.date / 1000)}|${m.type}|${norm(m.address)}|${String(m.body || '').slice(0, 40)}`;

function loadAndroidTexts(RAW) {
  const { dirs, label } = context(RAW);
  const out = [];
  const seen = new Set();
  for (const { rel, dir, since } of dirs) {
    const file = `${rel}/sms-ie/messages.ndjson`;
    for (const line of fs.readFileSync(path.join(dir, 'sms-ie', 'messages.ndjson'), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      if (since && (m.__parts ? +m.date * 1000 : +m.date) < since) continue;
      const key = messageKey(m);
      if (seen.has(key)) continue;
      seen.add(key);
      if (m.__parts) {
        if (m.msg_box !== '1' && m.msg_box !== '2') continue;
        const sent = m.msg_box === '2';
        const from = sent ? OWNER : label(m.__sender_address && m.__sender_address.address, m.__sender_address && m.__sender_address.__display_name);
        const others = (m.__recipient_addresses || []).map(a => label(a.address, a.__display_name));
        const people = [...new Set([from, ...others].filter(p => p && p !== OWNER))].sort();
        const text = m.__parts.filter(p => p.ct === 'text/plain' && p.text).map(p => p.text).join('\n').trim();
        const media = m.__parts.filter(p => /^(image|video|audio)\//.test(p.ct) || /^application\/(?!smil)/.test(p.ct));
        const attachments = media.map(p => p.ct.split('/')[0].replace('application', 'file'));
        // the export saves each part's file in sms-ie/data/ under the name the phone stored it by
        const files = media.map(p => { const f = p._data && path.join(dir, 'sms-ie', 'data', path.basename(p._data)); return f && fs.existsSync(f) ? f : null; });
        out.push({ ms: +m.date * 1000, sent, from, people, text, attachments, files, file });
      } else {
        if (m.type !== '1' && m.type !== '2') continue;
        const who = label(m.address, m.__display_name) || 'an unknown sender';
        out.push({ ms: +m.date, sent: m.type === '2', from: m.type === '2' ? OWNER : who, people: [who], text: (m.body || '').trim(), attachments: [], file });
      }
    }
  }
  return out.sort((a, b) => a.ms - b.ms);
}

function loadAndroidCalls(RAW) {
  const { dirs, label } = context(RAW);
  const out = [];
  const seen = new Set();
  for (const { rel, dir, since } of dirs) {
    const f = latest(dir, /^calls-.*\.json$/);
    if (!f) continue;
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const rows = text.trimStart().startsWith('[') ? JSON.parse(text) : text.split('\n').filter(l => l.trim()).map(JSON.parse);
    for (const c of rows) {
      if (since && +c.date < since) continue;
      const key = `${Math.round(+c.date / 1000)}|${norm(c.number)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ms: +c.date, type: CALL_TYPES[c.type] || `type ${c.type}`, seconds: +c.duration || 0, person: label(c.number, c.name) || 'an unknown number', file: `${rel}/${f}` });
    }
  }
  return out.sort((a, b) => a.ms - b.ms);
}

module.exports = { loadAndroidTexts, loadAndroidCalls, KNOWN, aliasResolver, norm, CALL_TYPES };
