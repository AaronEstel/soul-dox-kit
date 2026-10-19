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
    execFile(process.execPath, [DUMP, String(year)], { cwd: DATA, env: { ...process.env, SOULDOX_DATA: DATA }, maxBuffer: 1 << 30 },
      (err, out) => err ? reject(err) : resolve(out));
  });
}

// One year of source-dump output -> passages
function parseDump(text) {
  const out = [];
  let mode = null, day = null, thread = null;
  let entries = [];   // { day, text } for the open section
  const flush = () => {
    if (!entries.length) return;
    const byDay = new Map();
    // scrub whole messages before packing, so no identifier gets split across two passages
    for (const e of entries) (byDay.get(e.day) || byDay.set(e.day, []).get(e.day)).push({ n: 0, text: scrub(e.text) });
    for (const [d, lines] of byDay) {
      const head = dayName(d);
      const title = thread ? `${thread}, ${head}` : `${head}: posts, texts and notes`;
      const ctx = thread ? `${thread} — ${head}` : `${head} — posts, texts and notes`;
      for (const c of pack(lines)) out.push({ file: `timeline/daily/${d}.md`, kind: 'message', date: d, title, line: null, text: c.text, embed: `${ctx}\n${c.text}` });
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

// Every year the archive has day files for, three source-dump runs at a time
async function messageChunks(DATA, progress = () => {}) {
  const days = fs.readdirSync(path.join(DATA, 'timeline', 'daily')).filter(f => /^\d{4}-/.test(f)).sort();
  if (!days.length) return [];
  const first = +days[0].slice(0, 4), last = Math.min(+days[days.length - 1].slice(0, 4), new Date().getFullYear());
  const years = [];
  for (let y = first; y <= last; y++) years.push(y);
  const results = new Array(years.length);
  let next = 0, done = 0;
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
