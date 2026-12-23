#!/usr/bin/env node
// Gmail since the last Google Takeout, over IMAP: the mail that came after the newest message a Takeout mbox gave
// (scripts/parse-gmail.js), and from then on whatever is new since the last run. It saves what parse-gmail.js
// saves, in the same shape, under _raw/gmail/imap/: every message's date, sender, recipient and subject
// (headers.jsonl), the text of the owner's sent mail (sent.jsonl), and the text of the other messages in the
// threads the owner wrote in (replies.jsonl). sources/gmail.js reads both; a later Takeout takes over for the days
// it covers.
//
// It only reads. The mailbox is opened read-only and messages are fetched with PEEK, so nothing is marked read,
// moved or deleted. Spam and trash aren't in "All Mail" and are never looked at; drafts are skipped.
//
// Needs in the data repo's .env:
//   GMAIL_USER           the address
//   GMAIL_APP_PASSWORD   an app password (myaccount.google.com/apppasswords; the account needs 2-Step Verification)
//
// Usage: node scripts/fetch-gmail.js [--dry] [--since=YYYY-MM-DD]
//   --dry     say what there is to fetch and save nothing
//   --since   on the first run, start from this day rather than from the Takeout's last message

const fs = require('fs');
const path = require('path');
const { RAW } = require('./lib/paths');
const { env } = require('./lib/upkeep');
const { decodeMime, nameOf, splitPart, messageText } = require('./lib/mail');
const imap = require('./lib/imap');

const DIR = path.join(RAW, 'gmail', 'imap');
const STATE = path.join(DIR, 'state.json');
const FILES = { headers: path.join(DIR, 'headers.jsonl'), sent: path.join(DIR, 'sent.jsonl'), replies: path.join(DIR, 'replies.jsonl') };
const HEADER_FIELDS = 'BODY.PEEK[HEADER.FIELDS (DATE FROM TO CC SUBJECT)]';
const BODY_BYTES = 400000;   // of a message whose text is wanted: its text parts come before any attachment
const BATCH = 200;

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const sinceArg = (args.find((a) => a.startsWith('--since=')) || '').slice(8);

const jsonl = (file) => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const imapDate = (ms) => { const d = new Date(ms); return `${d.getUTCDate()}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()}`; };

// what a FETCH response says besides its literals
const thridOf = (t) => (t.match(/X-GM-THRID (\d+)/i) || [])[1] || '';
const labelsOf = (t) => (t.match(/X-GM-LABELS \(((?:[^()"]|"(?:[^"\\]|\\.)*")*)\)/i) || [])[1] || '';
const internalOf = (t) => Date.parse(((t.match(/INTERNALDATE "([^"]+)"/i) || [])[1] || '').replace(/^\s*(\d+)-(\w+)-(\d+) /, '$1 $2 $3 '));

// a fetched message -> the record parse-gmail.js makes of one, with its UID and thread, or null for a draft
function record(m, headers) {
  const labels = labelsOf(m.text);
  if (/\\Draft\b/i.test(labels)) return null;
  const sentDate = Date.parse((headers.date || '').trim());
  const ms = Number.isFinite(sentDate) ? sentDate : internalOf(m.text);
  if (!Number.isFinite(ms)) return null;
  return { ms, sent: /\\Sent\b/i.test(labels), from: decodeMime(nameOf(headers.from)), to: decodeMime(nameOf(headers.to)), cc: decodeMime(nameOf(headers.cc)),
    subject: decodeMime(headers.subject || '(no subject)').slice(0, 100), uid: m.uid, thread: thridOf(m.text) };
}

async function main() {
  const user = env().GMAIL_USER, pass = (env().GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass) { console.error('GMAIL_USER and GMAIL_APP_PASSWORD are needed in .env (an app password: myaccount.google.com/apppasswords)'); process.exit(1); }

  const c = await imap.connect({ host: env().GMAIL_IMAP_HOST || 'imap.gmail.com' });
  try {
    try { await c.login(user, pass); } catch (e) {
      throw new Error(`Gmail refused the sign-in (${e.message.slice(0, 120)}). Check GMAIL_USER, and make a new app password if this one was revoked.`);
    }
    const all = (await c.list()).find((b) => /\\All\b/i.test(b.flags));
    if (!all) throw new Error('no "All Mail" mailbox: in Gmail\'s settings (Labels), tick "Show in IMAP" for All Mail');
    const box = await c.examine(all.name);

    // Where to start: after the last UID read, or on the first run from the newest message a Takeout gave
    let state = {};
    try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { /* first run */ }
    const first = !state.lastUid || state.uidvalidity !== box.uidvalidity;
    let uids;
    if (first) {
      const now = Date.now();
      const takeoutLast = jsonl(path.join(RAW, 'gmail', 'headers.jsonl')).reduce((max, m) => (m.ms > max && m.ms < now ? m.ms : max), 0);
      const from = sinceArg ? Date.parse(`${sinceArg}T00:00:00Z`) : takeoutLast ? takeoutLast - 2 * 864e5 : now - 30 * 864e5;
      if (!Number.isFinite(from)) throw new Error(`--since=${sinceArg} isn't a date`);
      uids = await c.search(`SINCE ${imapDate(from)}`);
      console.log(`${state.lastUid ? 'the mailbox was rebuilt (new UIDVALIDITY): reading again' : 'first run: reading'} from ${new Date(from).toISOString().slice(0, 10)}, ${uids.length} messages`);
    } else {
      uids = (await c.search(`UID ${state.lastUid + 1}:*`)).filter((u) => u > state.lastUid);   // n:* always gives the last message
    }

    const had = first ? { headers: [], sent: [], replies: [] } : { headers: jsonl(FILES.headers), sent: jsonl(FILES.sent), replies: jsonl(FILES.replies) };
    const haveText = new Set([...had.sent, ...had.replies].map((m) => m.uid));
    const haveHeader = new Set(had.headers.map((m) => m.uid));

    // 1. every new message's headers
    const fresh = [];
    for (let i = 0; i < uids.length; i += BATCH) {
      for (const m of await c.fetch(uids.slice(i, i + BATCH), `X-GM-THRID X-GM-LABELS INTERNALDATE ${HEADER_FIELDS}`)) {
        if (haveHeader.has(m.uid)) continue;
        const rec = record(m, splitPart(`${(m.literals[0] || '').toString('utf8')}\r\n\r\n`).headers);
        if (rec) fresh.push(rec);
      }
    }
    fresh.sort((a, b) => a.uid - b.uid);

    // 2. whose text to save: the owner's own messages, and the others in the threads the owner wrote in. A thread
    // the owner has just written in for the first time is looked up whole, for the earlier messages in it.
    const written = new Set([...jsonl(path.join(RAW, 'gmail', 'sent.jsonl')), ...had.sent].map((m) => m.thread).filter(Boolean));
    const newlyWritten = new Set(fresh.filter((m) => m.sent && m.thread && !written.has(m.thread)).map((m) => m.thread));
    const want = new Set(fresh.filter((m) => m.sent || written.has(m.thread) || newlyWritten.has(m.thread)).map((m) => m.uid));
    for (const t of newlyWritten) for (const u of await c.search(`X-GM-THRID ${t}`)) if (!haveText.has(u)) want.add(u);

    if (dry) {
      console.log(`Gmail: ${fresh.length} new messages (${fresh.filter((m) => m.sent).length} sent); the text of ${want.size} would be saved. Nothing was saved (--dry).`);
      return;
    }

    // 3. their text
    const sent = [], replies = [];
    for (const uid of [...want].sort((a, b) => a - b)) {
      const [m] = await c.fetch([uid], `X-GM-THRID X-GM-LABELS INTERNALDATE BODY.PEEK[]<0.${BODY_BYTES}>`);
      if (!m || !m.literals[0]) continue;
      const { headers, body } = splitPart(m.literals[0].toString('utf8'));
      const rec = record(m, headers);
      if (!rec) continue;
      const text = messageText(headers, body);
      if (!text) continue;
      const { sent: mine, ...rest } = rec;
      (mine ? sent : replies).push({ ...rest, text });   // for an earlier message of a thread, its text is all that's kept here
    }

    // 4. save, the place reached last of all: a run that stops early saves nothing and starts over
    fs.mkdirSync(DIR, { recursive: true });
    const put = (file, rows) => { if (first) fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join('')); else if (rows.length) fs.appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join('')); };
    put(FILES.headers, fresh.map(({ cc, ...h }) => h));
    put(FILES.sent, sent);
    put(FILES.replies, replies);
    const lastUid = Math.max(first ? 0 : state.lastUid, box.uidnext - 1, ...uids);   // everything there when the mailbox was opened has been seen
    fs.writeFileSync(STATE, `${JSON.stringify({ uidvalidity: box.uidvalidity, lastUid, at: new Date().toISOString() }, null, 2)}\n`);
    console.log(`Gmail: ${fresh.length} new messages (${fresh.filter((m) => m.sent).length} sent), the text of ${sent.length} sent and ${replies.length} others in their threads, saved to _raw/gmail/imap/`);
  } finally {
    await c.logout();
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
