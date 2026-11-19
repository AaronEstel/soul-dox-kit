// Passages for the search index from the full text of messages, posts, notes and journals: whatever
// source-dump.js prints, read one year at a time. A conversation becomes one passage per thread per day (split
// when the day runs long); posts, texts and notes are packed by day. Text is masked (lib/pii.js) and former names
// are replaced (redact-deadname.js) here, since source-dump prints most sources as they are in _raw/.

const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { pack } = require('./archive-chunks');
const { maskPII } = require('./pii');
const { redactDeadnames } = require('../redact-deadname');

const DUMP = path.join(__dirname, '..', 'source-dump.js');
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = day => { const d = new Date(`${day}T12:00:00Z`); return isNaN(d) ? day : `${day}, ${DOW[d.getUTCDay()]}`; };
const scrub = s => redactDeadnames(maskPII(s));

// "Instagram DM: Jane (jane_123456789) — 4 messages" -> "Instagram DM: Jane": drop counts, folders and IDs
function threadName(title) {
  return title
    .replace(/\s+—\s+\d+ messages$/, '')
    .replace(/\s*\(full log, \d+ messages\)/, '')
    .replace(/\s*\((?:inbox|archived_threads|filtered_threads|message_requests|e2ee_cutover|[^()\s]*(?:\d{5,}|_)[^()\s]*)\)/g, '')
    .replace(/\b\d{9,}\b/g, 'an untitled thread')   // a thread the export names only by its ID
    .trim();
}

function dumpYear(DATA, year) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [DUMP, String(year), '--all', '--flat'], { cwd: DATA, env: { ...process.env, SOULDOX_DATA: DATA }, maxBuffer: 1 << 30 },
      (err, out) => err ? reject(err) : resolve(out));
  });
}

// One year of source-dump output -> passages
// A day section's entries, each "HH:MM <label>: text": tweets, posts, notes and documents stand alone, so a
// passage is about one thing; texts and calls with the same person, and comments in the same document, stay
// together like a conversation. -> { key, title }
const DAY_KINDS = [
  [/^Tweet @/, 'tweet'], [/^Liked reply to /, 'liked reply'], [/^FB /, 'Facebook'], [/^Reddit /, 'Reddit'],
  [/^Keep note /, 'Keep note'], [/^Roam daily page/, 'Roam'], [/^Blog (?:post|comment)/, 'blog'], [/^Document "/, 'document'],
];
function dayEntry(text, i, head) {
  const body = text.replace(/^\d{2}:\d{2} /, '');
  let m;
  if ((m = body.match(/^(?:Text (?:to|from) |Call with )([^:(]+)/))) return { key: `texts|${m[1].trim()}`, title: `Texts with ${m[1].trim()}, ${head}` };
  if ((m = body.match(/^(?:Comment|Tracked (?:insertion|deletion)) in "([^"]+)"/))) return { key: `doc|${m[1]}`, title: `${head}: comments in ${m[1]}` };
  const kind = DAY_KINDS.find(([re]) => re.test(body));
  return { key: `own|${i}`, title: `${head}: ${kind ? kind[1] : 'note'}` };
}

// Messages with nothing to read: an attachment or photo by itself, a reaction, a zero-length call. Left out, so a
// passage isn't a name repeated over attachment notices.
const EMPTY = /^(?:|.{1,60} sent an? (?:attachment|photo|video|sticker|GIF|voice message|audio clip)\.?|\[(?:\d+ )?(?:photos?|videos?|attachments?|stickers?|gifs?|audio|voice messages?|files?)\]|\[Call\] Started a call that lasted 0 minutes\.?|.{1,60} reacted .{1,8} to (?:your|a) message\.?|.{1,60} (?:called you|started a call|started a video chat|joined the call)\.?|You (?:missed a call from|called) .{1,60}|The (?:video )?call ended\.?|Liked a message\.?|\(no text\)(?: \[[^\]]*\])?)$/i;
const isEmpty = text => { const m = text.match(/^\d{2}:\d{2} [^:\n]{1,60}: ([\s\S]*)$/); return Boolean(m && EMPTY.test(m[1].trim())); };

function parseDump(text) {
  const out = [];
  let mode = null, day = null, thread = null;
  let entries = [];   // { day, text } for the open section
  const emit = (d, title, lines) => {
    for (const c of pack(lines)) out.push({ file: `timeline/daily/${d}.md`, kind: 'message', date: d, title, line: null, text: c.text, embed: `${title.replace(/, (\d{4}-)/, ' — $1')}\n${c.text}` });
  };
  const flush = () => {
    entries = entries.filter(e => !isEmpty(e.text));
    if (!entries.length) return;
    // scrub whole messages before packing, so no identifier gets split across two passages
    if (thread) {
      const byDay = new Map();
      for (const e of entries) (byDay.get(e.day) || byDay.set(e.day, []).get(e.day)).push({ n: 0, text: scrub(e.text) });
      for (const [d, lines] of byDay) emit(d, `${thread}, ${dayName(d)}`, lines);
    } else {
      const groups = new Map();
      entries.forEach((e, i) => {
        const g = dayEntry(e.text, i, dayName(e.day));
        if (!groups.has(g.key)) groups.set(g.key, { day: e.day, title: g.title, lines: [] });
        groups.get(g.key).lines.push({ n: 0, text: scrub(e.text) });
      });
      for (const g of groups.values()) emit(g.day, scrub(g.title), g.lines);
    }
    entries = [];
  };
  for (const raw of text.split('\n')) {
    let m;
    if ((m = raw.match(/^## (\d{4}-\d{2}-\d{2})$/))) { flush(); mode = 'day'; day = m[1]; thread = null; continue; }
    if ((m = raw.match(/^### (.+)$/))) { flush(); mode = 'thread'; thread = scrub(threadName(m[1])); continue; }
    if (!mode) continue;
    if (mode === 'day' && (m = raw.match(/^\[(\d{2}:\d{2})\] (.*)$/))) { entries.push({ day, text: `${m[1]} ${m[2]}` }); continue; }
    if (mode === 'thread' && (m = raw.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) (.*)$/))) { entries.push({ day: m[1], text: `${m[2]} ${m[3]}` }); continue; }
    if (raw.trim() && entries.length) entries[entries.length - 1].text += `\n${raw}`;   // a multi-line message
  }
  flush();
  return out;
}

// Every year the archive has day files for, three source-dump runs at a time (after the first, which saves the
// records for the others to read: lib/record-cache.js)
async function messageChunks(DATA, progress = () => {}) {
  const days = fs.readdirSync(path.join(DATA, 'timeline', 'daily')).filter(f => /^\d{4}-/.test(f)).sort();
  if (!days.length) return [];
  const first = +days[0].slice(0, 4), last = Math.min(+days[days.length - 1].slice(0, 4), new Date().getFullYear());
  const years = [];
  for (let y = first; y <= last; y++) years.push(y);
  const results = new Array(years.length);
  let next = 0, done = 0;
  results[next++] = parseDump(await dumpYear(DATA, years[0]));
  progress(++done, years.length);
  await Promise.all([0, 1, 2].map(async () => {
    while (next < years.length) {
      const i = next++;
      results[i] = parseDump(await dumpYear(DATA, years[i]));
      progress(++done, years.length);
    }
  }));
  return results.flat();
}

module.exports = { messageChunks, parseDump, threadName };
