#!/usr/bin/env node
// Writes a note onto a day line. Most lines of a day are generated from the sources when the day is read
// (lib/days.js) and stand in no file, so there is nothing to edit. This puts such a line into its day file with
// your text added, keeping its time, label, counts and citation, so the file's line stands for the generated one
// from then on (the label still matches). It is how a rollup gives a conversation its one-line summary.
//
// Usage:
//   node scripts/annotate.js 2019-06-12 "Messenger: Jane Doe" "plans the move-in; Sam can't make Saturday"
//   node scripts/annotate.js 2019-06-12 "Reddit Comment" "the long one about moving" --match "r/movingtips"
//         when the label comes more than once that day: --match is any part of the line you mean
//   node scripts/annotate.js 2019-06-12 "Photos" --materialize
//         put the generated line into the day file as it is, to edit there freely
//   node scripts/annotate.js --file notes.jsonl
//         many at once, one JSON object per line: { "day": "2019-06-12", "label": "Messenger: Jane Doe",
//         "text": "plans the move-in" }, with "match", "materialize": true or "replace": true where needed
//   --replace   the line already stands in the day file with a summary: put this one in its place
//   --dry       print what would be written and write nothing
//
// The line is written the way rollups have always left them:
//   - **Messenger: Jane Doe**: plans the move-in — *Source: …*                  (a line that said nothing itself)
//   - [20:33] **Texts: Jane Doe**: asks about Saturday (12 messages) — *Source: …*   (its count goes to the end)
//   - **Telegram: Sam Lee**: 7 messages — settles the trip dates — *Source: …*   (after what the line already says)
// A line recognized by its whole text (a source with several lines under one label) always gets the note after
// what it says. Your text is masked like any other line. A brand-new event of your own is a plain edit of the day
// file (under ## Events), not this script's business.
//
// Each day is checked afterwards: any other generated line that would stop showing because of the new one (a
// source whose day counts as done once its file is cited) is put into the file as it is, and said.

const fs = require('fs');
const path = require('path');
const { withPluginFlags, addEvents, scrub } = require('./lib/plugins');
withPluginFlags();
const { DAILY } = require('./lib/paths');
const days = require('./lib/days');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const words = args.filter((a, i) => !a.startsWith('--') && !['--match', '--file'].includes(args[i - 1]));
const dry = has('--dry');

const jobs = [];
if (opt('--file')) {
  for (const [i, l] of fs.readFileSync(opt('--file'), 'utf8').split(/\r?\n/).entries()) {
    if (!l.trim()) continue;
    try { jobs.push({ ...JSON.parse(l), n: i + 1 }); } catch (e) { console.error(`${opt('--file')} line ${i + 1}: not JSON (${e.message})`); process.exit(1); }
  }
} else if (words.length >= 2) {
  jobs.push({ day: words[0], label: words[1], text: words[2], match: opt('--match'), materialize: has('--materialize'), replace: has('--replace') });
}
if (!jobs.length) {
  console.error('Usage: node scripts/annotate.js YYYY-MM-DD "Label" "text" [--match "part of the line"] [--replace] [--dry]\n       node scripts/annotate.js YYYY-MM-DD "Label" --materialize\n       node scripts/annotate.js --file notes.jsonl');
  process.exit(1);
}

const first = (line) => line.split('\n')[0];
const labelOf = (line) => (first(line).match(/^- (?:\[\d{1,2}:\d{2}\] )?\*\*([^*]+)\*\*/) || [])[1] || null;
const SOURCE = ' — *Source: ';

// A generated line with a note. plain: after everything the line says (its whole text stays as it is).
// Otherwise as rollups write them: a line with nothing after its label takes the note there and its count last.
function noted(line, note, plain) {
  const cut = line.lastIndexOf(SOURCE);
  const body = cut < 0 ? line : line.slice(0, cut), source = cut < 0 ? '' : line.slice(cut);
  const m = body.match(/^(- (?:\[\d{1,2}:\d{2}\] )?\*\*[^*]+\*\*)( \([^()]*\))?([^:\n]*)$/);
  if (plain || !m) return `${body} — ${note}${source}`;
  return `${m[1]}${m[3]}: ${note}${m[2] || ''}${source}`;
}

noted.done = new Set();   // the generated lines given a note in this run, each as its day, a newline, the line
const files = new Map();   // day -> the day file's text as it will be written (null: none yet)
const read = (day) => { if (!files.has(day)) { try { files.set(day, fs.readFileSync(path.join(DAILY, `${day}.md`), 'utf8')); } catch { files.set(day, null); } } return files.get(day); };
const view = () => days.fileView(new Map([...files].filter(([, t]) => t != null)));
const shows = (day, line) => days.mergeDay(day, view()).parts.some((p) => p.added.includes(line));

days.sync({ records: false });   // the days as the store has them; no export is read here
let done = 0, failed = 0;
const touched = new Set();
const fail = (job, msg) => { failed++; console.error(`${job.n ? `line ${job.n}: ` : ''}${job.day} "${job.label}": ${msg}`); };

for (const job of jobs) {
  const { day } = job;
  const label = String(job.label || '').replace(/^\*\*|\*\*$/g, '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '') || !label) { fail(job, 'needs a day (YYYY-MM-DD) and a label'); continue; }
  const note = job.materialize ? null : scrub(String(job.text || '').replace(/\s*\n\s*/g, ' ').trim());
  if (!job.materialize && !note) { fail(job, 'no text given (or --materialize)'); continue; }
  // the plugins' lines for the day under that label, and which of them the day shows (the rest stand in the file)
  const mine = days.storedLines(day).filter((g) => labelOf(g.line) === label && (!job.match || g.line.includes(job.match)));
  if (!mine.length) {
    const others = [...new Set(days.storedLines(day).map((g) => labelOf(g.line)).filter(Boolean))];
    fail(job, `no generated line with that label${job.match ? ' and text' : ''}. ${others.length ? `That day has: ${others.slice(0, 30).join(' | ')}` : 'Nothing is generated for that day.'} A line that only stands in the day file is edited there.`);
    continue;
  }
  // (two plugins can make a line under one label, an older and a fuller export of a conversation: one shows)
  const shown = mine.filter((g) => shows(day, g.line));
  if (shown.length > 1 || (!shown.length && mine.length > 1 && new Set(mine.map((g) => g.key)).size > 1)) {
    fail(job, `${(shown.length ? shown : mine).length} lines have that label; add "match" (--match) with part of the one you mean:\n${(shown.length ? shown : mine).map((g) => `    ${first(g.line).slice(0, 160)}`).join('\n')}`);
    continue;
  }
  const g = shown[0] || mine[0];
  const file = read(day);
  const showing = shown.length === 1;
  if (!showing) {
    // it stands in the file already, under its label
    const old = (file || '').split('\n').find((x) => x.startsWith('- ') && x.includes(g.key)) || (file || '').split('\n').find((x) => labelOf(x) === label && (!job.match || x.includes(job.match)));
    if (job.materialize) { console.log(`${day} "${label}": already in the day file`); continue; }
    if (!job.replace) { fail(job, `that line already stands in the day file${old ? `:\n    ${old.slice(0, 200)}\n  ` : '; '}edit it there, or pass --replace ("replace": true) to put this text in its place`); continue; }
    if (!old) { fail(job, 'the day file stands for that line without a line of that label (its source file is cited, or a plugin counts it as recorded elsewhere): edit the file by hand'); continue; }
    const next = file.slice(file.indexOf(old) + old.length).split('\n')[1] || '';
    if (g.line.includes('\n') || (next.trim() && !/^(- |#)/.test(next))) { fail(job, 'that line runs over several rows: edit it in the day file'); continue; }
    let line = noted(g.line, note, Boolean(g.whole));
    files.set(day, file.replace(old, () => line));
    if (shows(day, g.line)) { line = noted(g.line, note, true); files.set(day, file.replace(old, () => line)); }
    if (shows(day, g.line)) { files.set(day, file); fail(job, 'the rewritten line would no longer stand for the generated one: edit the file by hand'); continue; }
    console.log(`${day} ${line.slice(0, 220)}`);
  } else {
    let line = job.materialize ? g.line : noted(g.line, note, Boolean(g.whole) || g.line.includes('\n'));
    files.set(day, addEvents(file, day, [line]));
    // the file's line must stand for the generated one; if the usual form doesn't, the note goes after all of it
    if (!job.materialize && shows(day, g.line)) { line = noted(g.line, note, true); files.set(day, addEvents(file, day, [line])); }
    if (shows(day, g.line)) { files.set(day, file); fail(job, 'the line would show twice (the generated one isn\'t recognized in what would be written): --materialize it and edit the file'); continue; }
    console.log(`${day} ${first(line).slice(0, 220)}`);
  }
  touched.add(day);
  noted.done.add(`${day}\n${g.line}`);
  done++;
}

// Anything else that would stop showing because of what was written is put into its file as it is
if (touched.size) {
  const before = new Map();   // day -> lines shown before, with the files as they were on disk
  const disk = days.fileView();
  // days whose plugins look at other days' files (present()) can change too: every day that had such a look
  const watch = new Set([...touched, ...require('./lib/store').all('SELECT day FROM d.days WHERE deps IS NOT NULL').map((r) => r.day)]);
  for (const d of watch) before.set(d, days.mergeDay(d, disk).parts.flatMap((p) => p.added));
  for (let round = 0; round < 5; round++) {
    let more = 0;
    for (const d of watch) {
      const now = new Set(days.mergeDay(d, view()).parts.flatMap((p) => p.added));
      const text = read(d) || '';
      // gone from the day and not standing in its file: it would be lost
      const lost = before.get(d).filter((l) => !now.has(l) && !text.includes(first(l)) && !noted.done.has(`${d}\n${l}`));
      if (!lost.length) continue;
      files.set(d, addEvents(read(d), d, lost));
      more += lost.length;
      for (const l of lost) console.log(`${d} kept in the day file as it is, since it would no longer be generated: ${first(l).slice(0, 160)}`);
    }
    if (!more) break;
  }
}

if (!dry) {
  for (const [day, text] of files) {
    if (text == null) continue;
    const f = path.join(DAILY, `${day}.md`);
    let was = null;
    try { was = fs.readFileSync(f, 'utf8'); } catch { /* a new day file */ }
    if (was !== text) { fs.mkdirSync(DAILY, { recursive: true }); fs.writeFileSync(f, text); }
  }
  days.sync({ again: true, records: false });
}
console.log(`${dry ? 'would write' : 'wrote'} ${done} line${done === 1 ? '' : 's'} into ${touched.size} day file${touched.size === 1 ? '' : 's'}${failed ? `; ${failed} not done (see above)` : ''}`);
if (failed) process.exitCode = 1;
