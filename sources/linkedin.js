// LinkedIn's data export (Settings → Data privacy → Get a copy of your data, "the works"), unzipped into
// _raw/LinkedIn/extracted/. What has a date becomes a record:
//   messages.csv                       messages (mostly recruiters'): one "LinkedIn: Name" line per conversation per day
//   Connections.csv                    who was connected with, and their position then: "LinkedIn connections"
//   Endorsement_{Given,Received}_Info  skills endorsed, by person: "LinkedIn endorsements"
//   Jobs/Job Applications.csv          "LinkedIn job application"
//   Shares_*.csv                       the owner's posts with words: "LinkedIn post"
//   Company Follows.csv, Member_Follows_*.csv   "LinkedIn follows"
//   Registration.csv                   the day the account was made
// Profile, positions, education and skills have no dates worth a line (a resume says them better); contact details,
// imported contacts, sign-ins and ad data are left unread.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'LinkedIn', 'extracted');

// A CSV with quoted fields that may hold commas and line breaks; `from` names the header's first column, for the
// files that open with a note
function csv(file, from) {
  if (!fs.existsSync(file)) return [];
  const t = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const rows = [];
  let row = [], v = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { v += '"'; i++; } else if (c === '"') q = false; else v += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(v); v = ''; }
    else if (c === '\n') { row.push(v); v = ''; rows.push(row); row = []; }
    else if (c !== '\r') v += c;
  }
  if (v || row.length) { row.push(v); rows.push(row); }
  const at = from ? rows.findIndex((r) => r[0] === from) : 0;
  if (at < 0 || !rows[at]) return [];
  const head = rows[at].map((h) => h.trim());
  return rows.slice(at + 1).filter((r) => r.length > 1 || (r[0] || '').trim()).map((r) => Object.fromEntries(head.map((h, j) => [h, (r[j] || '').trim()])));
}
const named = (d, re) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => re.test(f)).sort().map((f) => path.join(d, f)) : []);

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
// "2015/03/03 00:46:38 UTC", "2015-05-06 07:12:19" (UTC) -> ms
const utc = (s) => { const m = (s || '').match(/^(\d{4})[-/](\d{2})[-/](\d{2}) (\d{2}):(\d{2}):(\d{2})/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null; };
// "31 Dec 2021", "3/24/15, 12:40 PM", "Tue Sep 06 07:44:29 UTC 2016" -> the date as written
function dayOf(s) {
  let m = (s || '').match(/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(m[1])}`;
  m = (s || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}),/);
  if (m) return `20${m[3]}-${pad(m[1])}-${pad(m[2])}`;
  m = (s || '').match(/^[A-Za-z]{3} ([A-Za-z]{3}) (\d{2}) [\d:]+ UTC (\d{4})$/);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${m[2]}`;
  return null;
}
const plain = (t) => (t || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim();
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');
const cut = (t, max = 200) => { const one = t.replace(/\s+/g, ' '); return one.length <= max ? one : `${one.slice(0, max).replace(/\s+\S*$/, '')}…`; };

module.exports = {
  id: 'linkedin',
  name: 'LinkedIn',
  describe: 'linkedin.com → Settings → Data privacy → Get a copy of your data; unzip into _raw/LinkedIn/extracted/',
  folder: 'LinkedIn/extracted',
  detect: (ctx) => fs.existsSync(path.join(dir(ctx), 'Connections.csv')) || fs.existsSync(path.join(dir(ctx), 'messages.csv')),
  dedupe: 'label',
  dump: { message: 'thread', post: 'posts' },

  *read(ctx) {
    const d = dir(ctx);
    const file = (name) => path.join(d, name);
    const ref = (f, locator) => ({ file: ctx.rel(f), ...(locator ? { locator } : {}) });
    const me = csv(file('Profile.csv'))[0];
    const mine = new Set([...(ctx.config.owner.displayNames || []), ...(me ? [`${me['First Name']} ${me['Last Name']}`] : [])].map((n) => n.toLowerCase()));
    const self = (name) => mine.has((name || '').toLowerCase()) || (name || '').split(' ')[0] === ctx.config.owner.name;

    for (const m of csv(file('messages.csv'))) {
      const time = utc(m.DATE);
      if (!time) continue;
      const other = self(m.FROM) ? m.TO : m.FROM;
      yield {
        id: `message:${m['CONVERSATION ID']}:${m.DATE}`, kind: 'message', time,
        thread: `LinkedIn: ${other || m['CONVERSATION TITLE'] || 'a LinkedIn member'}`,
        author: self(m.FROM) ? ctx.config.owner.name : m.FROM || 'a LinkedIn member',
        text: [m.SUBJECT, plain(m.CONTENT)].filter(Boolean).join(' — '),
        ref: ref(file('messages.csv'), `conversation ${m['CONVERSATION ID']}`),
      };
    }
    for (const c of csv(file('Connections.csv'), 'First Name')) {
      const day = dayOf(c['Connected On']), name = `${c['First Name']} ${c['Last Name']}`.trim();
      if (!day || !name) continue;
      yield { id: `connection:${c.URL || name}`, kind: 'connection', day, people: [name], text: '', data: { name, as: [c.Position, c.Company].filter(Boolean).join(', ') }, ref: ref(file('Connections.csv')) };
    }
    for (const [f, given] of [['Endorsement_Given_Info.csv', true], ['Endorsement_Received_Info.csv', false]]) {
      for (const e of csv(file(f))) {
        const time = utc(e['Endorsement Date']);
        const name = `${e[given ? 'Endorsee First Name' : 'Endorser First Name']} ${e[given ? 'Endorsee Last Name' : 'Endorser Last Name']}`.trim();
        if (!time || !name) continue;
        yield { id: `endorsement:${given ? 'to' : 'from'}:${name}:${e['Skill Name']}`, kind: 'endorsement', time, people: [name], text: '', data: { name, skill: e['Skill Name'], given }, ref: ref(file(f)) };
      }
    }
    for (const a of csv(file(path.join('Jobs', 'Job Applications.csv')))) {
      const day = dayOf(a['Application Date']);
      if (day) yield { id: `application:${day}:${a['Company Name']}:${a['Job Title']}`, kind: 'application', day, text: '', data: { job: a['Job Title'], company: a['Company Name'] }, ref: ref(file(path.join('Jobs', 'Job Applications.csv'))) };
    }
    for (const f of named(d, /^Shares.*\.csv$/)) for (const s of csv(f)) {
      const time = utc(s.Date), text = plain(s.ShareCommentary);
      if (time && text) yield { id: `share:${s.ShareLink || s.Date}`, kind: 'post', time, thread: 'LinkedIn post', text, links: [s.SharedUrl].filter(Boolean), ref: ref(f) };
    }
    for (const c of csv(file('Company Follows.csv'))) {
      const day = dayOf(c['Followed On']);
      if (day && c.Organization) yield { id: `follow:company:${c.Organization}`, kind: 'follow', day, text: '', data: { name: c.Organization }, ref: ref(file('Company Follows.csv')) };
    }
    for (const f of named(d, /^Member_Follows.*\.csv$/)) for (const m of csv(f)) {
      const time = utc(m.Date);
      if (time && m.FullName) yield { id: `follow:member:${m.FullName}:${m.Status}`, kind: 'follow', time, text: '', data: { name: m.FullName, un: /^unfollow/i.test(m.Status) }, ref: ref(f) };
    }
    const reg = csv(file('Registration.csv'))[0];
    if (reg && dayOf(reg['Registered At'])) yield { id: 'registered', kind: 'account', day: dayOf(reg['Registered At']), text: '', data: {}, ref: ref(file('Registration.csv')) };
  },

  lines(records) {
    const out = [];
    const of = (kind) => records.filter((r) => r.kind === kind);
    const threads = new Map();
    for (const r of of('message')) (threads.get(r.thread) || threads.set(r.thread, []).get(r.thread)).push(r);
    for (const [thread, rs] of threads) out.push({ label: thread, text: `${rs.length} ${rs.length === 1 ? 'message' : 'messages'}`, ref: { file: rs[0].ref.file } });
    const met = of('connection');
    if (met.length) out.push({ label: 'LinkedIn connections', text: `connected with ${list(met.map((r) => `${r.data.name}${r.data.as ? ` (${r.data.as})` : ''}`))}`, ref: { file: met[0].ref.file } });
    const ends = of('endorsement');
    if (ends.length) {
      const by = new Map();
      for (const r of ends) { const k = `${r.data.given ? 'endorsed' : 'endorsed by'} ${r.data.name}`; (by.get(k) || by.set(k, []).get(k)).push(r.data.skill); }
      out.push({ label: 'LinkedIn endorsements', text: [...by].map(([k, skills]) => `${k} for ${list([...new Set(skills)])}`).join('; '), ref: { file: ends[0].ref.file } });
    }
    for (const r of of('application')) out.push({ label: 'LinkedIn job application', text: `${r.data.job}${r.data.company ? ` at ${r.data.company}` : ''}`, ref: { file: r.ref.file } });
    for (const r of of('post')) out.push({ label: 'LinkedIn post', text: cut(r.text), ref: { file: r.ref.file } });
    const fol = of('follow');
    if (fol.length) {
      const on = fol.filter((r) => !r.data.un).map((r) => r.data.name), off = fol.filter((r) => r.data.un).map((r) => r.data.name);
      out.push({ label: 'LinkedIn follows', text: [...(on.length ? [`followed ${list(on)}`] : []), ...(off.length ? [`unfollowed ${list(off)}`] : [])].join('; '), ref: { file: fol[0].ref.file } });
    }
    for (const r of of('account')) out.push({ label: 'LinkedIn', text: 'account created', ref: { file: r.ref.file } });
    return out;
  },
};
