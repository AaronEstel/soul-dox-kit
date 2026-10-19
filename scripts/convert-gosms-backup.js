#!/usr/bin/env node
// Converts a GO SMS Pro local backup (GOSMS/backup/localbr/<date>[s].zip, which holds .temp/gosms_sys*.xml:
// <GoSms><SMS><address/><contactName/><date ms/><type 1 received, 2 sent/><body/></SMS>...) into the
// SMS Import/Export layout that scripts/lib/android-sms.js reads: sms-ie/messages.ndjson (SMS rows only;
// GO SMS's [s] backup has no MMS) and contacts-gosms.json built from the contact names GO SMS stored with
// each message. Drafts, queued and other types are kept as-is and skipped by the loader.
//
// Usage: node scripts/convert-gosms-backup.js <gosms_sys*.xml> <phone dir>

const fs = require('fs');
const path = require('path');

const [xmlFile, outDir] = process.argv.slice(2);
if (!xmlFile || !outDir) { console.error('Usage: node scripts/convert-gosms-backup.js <gosms_sys*.xml> <phone dir>'); process.exit(1); }
const xml = fs.readFileSync(xmlFile, 'utf8');
const unescape = s => String(s || '')
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const get = (s, k) => { const m = s.match(new RegExp(`<${k}>([\\s\\S]*?)</${k}>`)); return m ? unescape(m[1]) : null; };

const rows = [];
const contacts = {};
for (const [, s] of xml.matchAll(/<SMS>([\s\S]*?)<\/SMS>/g)) {
  const address = get(s, 'address'), name = get(s, 'contactName');
  rows.push({ _id: get(s, '_id'), address, date: get(s, 'date'), type: get(s, 'type'), read: get(s, 'read'), body: get(s, 'body') });
  // only phone numbers (GO SMS's own announcements come from an @go.chat address)
  if (address && /\d{7}/.test(address.replace(/\D/g, '')) && name && name !== address && /[a-z]/i.test(name)) contacts[name] ||= new Set(), contacts[name].add(address);
}
fs.mkdirSync(path.join(outDir, 'sms-ie'), { recursive: true });
fs.writeFileSync(path.join(outDir, 'sms-ie', 'messages.ndjson'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const contactList = Object.entries(contacts).map(([name, nums]) => ({ display_name: name, raw_contacts: [{ contacts_data: [...nums].map(n => ({ mimetype: 'vnd.android.cursor.item/phone_v2', data1: n })) }] }));
fs.writeFileSync(path.join(outDir, 'contacts-gosms.json'), JSON.stringify(contactList, null, 1));
console.log(`${rows.length} messages, ${contactList.length} named contacts`);
