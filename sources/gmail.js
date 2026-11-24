// Gmail: the messages' headers that scripts/parse-gmail.js saves from Google Takeout's mbox into
// _raw/gmail/headers.jsonl (the mbox itself is too big to read whole). Messages before Gmail opened (April 2004)
// are spam with forged dates and are left out. Timeline: a line a day for mail received (the first three senders
// and subjects) and one for mail sent. The text of the threads the owner wrote in (his messages in
// _raw/gmail/sent.jsonl, the others in replies.jsonl, both from the same script) makes no line of its own:
// source-dump.js and search read it as conversations, a thread a Gmail thread, with identifiers masked. The viewer keeps its own mbox reader, which opens the messages themselves.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'gmail', 'headers.jsonl');
const SRC = '_raw/google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox';

module.exports = {
  id: 'gmail',
  name: 'Gmail',
  describe: 'Google Takeout → Mail (mbox); unzip into _raw/google/extracted/, then node scripts/parse-gmail.js',
  folder: 'gmail',
  viewer: false,
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'label',   // one received line and one sent line a day; their text gets cleaned by hand at times
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: { mail: 'thread' },
  maskDump: true,

  *read(ctx) {
    for (const [i, line] of fs.readFileSync(file(ctx), 'utf8').split('\n').entries()) {
      if (!line) continue;
      const m = JSON.parse(line);
      if (new Date(m.ms).toISOString().slice(0, 10) < '2004-04-01') continue;
      yield { id: `${i}`, kind: m.sent ? 'sent' : 'received', time: m.ms, text: m.subject, data: { from: m.from, to: m.to }, ref: { file: SRC } };
    }
    // the text of the threads the owner wrote in: his messages (sent.jsonl) and the others (replies.jsonl)
    const mail = [];
    for (const [f, sent] of [['sent.jsonl', true], ['replies.jsonl', false]]) {
      const p = path.join(ctx.RAW, 'gmail', f);
      if (fs.existsSync(p)) for (const line of fs.readFileSync(p, 'utf8').split('\n')) if (line) mail.push({ ...JSON.parse(line), sent });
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
        people: m.sent ? (to ? [to] : []) : [m.from], text: m.sent && to ? `[to ${to}] ${m.text}` : m.text, ref: { file: SRC } };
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
