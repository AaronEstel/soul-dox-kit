// Gmail: the messages' headers that scripts/parse-gmail.js saves from Google Takeout's mbox into
// _raw/gmail/headers.jsonl (the mbox itself is too big to read whole). Messages before Gmail opened (April 2004)
// are spam with forged dates and are left out. Timeline: a line a day for mail received (the first three senders
// and subjects) and one for mail sent. The text of the threads the owner wrote in (his messages in
// _raw/gmail/sent.jsonl, the others in replies.jsonl, both from the same script) makes no line of its own:
// source-dump.js and search read it as conversations, a thread a Gmail thread, with identifiers masked. The viewer keeps its own mbox reader, which opens the messages themselves.
// Mail since the Takeout comes from scripts/fetch-gmail.js (IMAP) in the same three files under _raw/gmail/imap/:
// its headers count from the Takeout's newest message on, so a later Takeout takes over for the days it covers.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'gmail', 'headers.jsonl');
const SRC = '_raw/google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox';
const IMAP = '_raw/gmail/imap/headers.jsonl';
const rows = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

module.exports = {
  id: 'gmail',
  name: 'Gmail',
  describe: 'Google Takeout → Mail (mbox); unzip into _raw/google/extracted/, then node scripts/parse-gmail.js. Mail since then: node scripts/fetch-gmail.js (IMAP, an app password in .env)',
  folder: 'gmail',
  viewer: false,
  detect: (ctx) => fs.existsSync(file(ctx)) || fs.existsSync(path.join(ctx.RAW, 'gmail', 'imap', 'headers.jsonl')),
  dedupe: 'label',   // one received line and one sent line a day; their text gets cleaned by hand at times
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: { mail: 'thread' },
  maskDump: true,

  *read(ctx) {
    let last = 0;   // the Takeout's newest message (a forged date in the future doesn't count)
    const now = Date.now();
    for (const [i, m] of rows(file(ctx)).entries()) {
      if (new Date(m.ms).toISOString().slice(0, 10) < '2004-04-01') continue;
      if (m.ms > last && m.ms < now) last = m.ms;
      yield { id: `${i}`, kind: m.sent ? 'sent' : 'received', time: m.ms, text: m.subject, data: { from: m.from, to: m.to }, ref: { file: SRC } };
    }
    const uids = new Set();
    for (const m of rows(path.join(ctx.RAW, 'gmail', 'imap', 'headers.jsonl'))) {
      if (m.ms <= last || uids.has(m.uid)) continue;
      uids.add(m.uid);
      yield { id: `imap:${m.uid}`, kind: m.sent ? 'sent' : 'received', time: m.ms, text: m.subject, data: { from: m.from, to: m.to }, ref: { file: IMAP } };
    }
    // the text of the threads the owner wrote in: his messages (sent.jsonl) and the others (replies.jsonl)
    const mail = [];
    // the Takeout's first: a message both have is told apart by its time, sender and subject below, and kept once
    for (const [f, sent] of [['sent.jsonl', true], ['replies.jsonl', false], ['imap/sent.jsonl', true], ['imap/replies.jsonl', false]]) {
      for (const m of rows(path.join(ctx.RAW, 'gmail', f))) mail.push({ ...m, sent, imap: f.startsWith('imap/') });
    }
    mail.sort((a, b) => a.ms - b.ms);
    const bare = (s) => (s || '').replace(/^((re|fwd?|fw|aw)\s*:\s*)+/i, '').trim() || '(no subject)';
    const names = new Map();   // a thread's name: its first message's subject
    for (const m of mail) { const t = m.thread || `subject:${bare(m.subject)}`; if (!names.has(t)) names.set(t, bare(m.subject)); m.t = t; }
    const seen = new Set();
    for (const m of mail) {
      const id = m.sent ? `text:${m.ms}:${m.subject}` : `reply:${m.ms}:${m.from}:${m.subject}`;
      if (seen.has(id) || new Date(m.ms).toISOString().slice(0, 10) < '2004-04-01') continue;
      if (!m.sent && /mail delivery (subsystem|system)|mailer-daemon|postmaster/i.test(m.from)) continue;   // bounces
      seen.add(id);
      const to = [m.to, m.cc].filter(Boolean).join(', ');
      yield { id, kind: 'mail', time: m.ms, thread: `Gmail: ${names.get(m.t)}`, author: m.sent ? ctx.config.owner.name : m.from,
        people: m.sent ? (to ? [to] : []) : [m.from], text: m.sent && to ? `[to ${to}] ${m.text}` : m.text, ref: { file: m.imap ? IMAP : SRC } };
    }
  },

  lines(records) {
    const out = [];
    const got = records.filter((r) => r.kind === 'received'), sent = records.filter((r) => r.kind === 'sent');
    if (got.length) out.push({ label: 'Gmail', text: `${got.length} received — ${got.slice(0, 3).map((e) => `${e.data.from} — "${e.text}"`).join(' · ')}${got.length > 3 ? ` (+${got.length - 3} more)` : ''}`, ref: got[0].ref });
    if (sent.length) out.push({ label: 'Gmail (sent)', text: `${sent.length} sent — ${sent.slice(0, 3).map((e) => `"${e.text}"`).join(' · ')}${sent.length > 3 ? ` (+${sent.length - 3} more)` : ''}`, ref: sent[0].ref });
    return out;
  },
};
