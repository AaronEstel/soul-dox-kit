#!/usr/bin/env node
// Writes a day's summary into its day file: a sentence or three on what the day was, a mood when the sources
// support one, and notes (inferences about the day: a nap, a drink, an evening together). A rollup writes these
// for every day of the month it has just read. The day file ends up as
//
//   # 2019-06-12
//
//   ## Summary
//   Moving day: Jane and Sam loaded the truck by noon, drove to Leeds and had the keys by six.
//
//   **Mood:** good — "finally out of that flat" (to Sam); a long celebratory call with her sister
//
//   ## Events
//   (the lines given a summary; the rest are generated when the day is read)
//
//   ## Notes
//   - Likely no dinner: nothing between 5 PM and midnight but messages
//
// Usage:
//   node scripts/day-summary.js 2019-06-12 "Moving day: …" [--mood good --why "…"] [--note "…"]
//   node scripts/day-summary.js --file .claude/days-2019-06.jsonl
//         one JSON object per line: { "day": "2019-06-12", "summary": "…", "mood": "low", "why": "…", "notes": ["…"] }
//         (every field but day optional: a day can get a mood or a note without a summary)
//   node scripts/day-summary.js --status [YYYY|YYYY-MM]   how many days have a summary, by month
//   --dry   print what would be written and write nothing
//
// mood is one of: rough, low, mixed, steady, good, great (so it can be charted), with --why naming what it rests
// on. Give one only when two or more things in the day point the same way. A summary or mood given again takes
// the old one's place; a note is added unless the day has it already. Text is masked like any other line. The
// wake window is not written here: it is worked out from the records whenever the day is read (lib/day-stats.js),
// so add a note about sleep only when the day's own words say more than the clock times do.

const fs = require('fs');
const path = require('path');
const { withPluginFlags, scrub } = require('./lib/plugins');
withPluginFlags();
const { DAILY } = require('./lib/paths');

const MOODS = ['rough', 'low', 'mixed', 'steady', 'good', 'great'];
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const dry = has('--dry');
const tidy = (s) => scrub(String(s || '').replace(/\s*\n\s*/g, ' ').trim());

// A day file's text as { head: lines before the first ## section, sections: [{ name, lines }] }
function parse(text, day) {
  const out = { head: [], sections: [] };
  let now = null;
  for (const l of (text || `# ${day}\n`).replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n')) {
    const h = l.match(/^##\s+(.+?)\s*$/);
    if (h) { now = { name: h[1], lines: [] }; out.sections.push(now); } else (now ? now.lines : out.head).push(l);
  }
  return out;
}
const trim = (lines) => { const x = [...lines]; while (x.length && !x[0].trim()) x.shift(); while (x.length && !x[x.length - 1].trim()) x.pop(); return x; };
function print(doc) {
  const blocks = [trim(doc.head).join('\n')];
  for (const s of doc.sections) blocks.push([`## ${s.name}`, ...trim(s.lines)].join('\n'));
  return blocks.join('\n\n') + '\n';
}
const find = (doc, name) => doc.sections.find((s) => s.name.toLowerCase() === name);

function apply(text, job) {
  const doc = parse(text, job.day);
  if (job.summary || job.mood) {
    let sec = find(doc, 'summary');
    if (!sec) { sec = { name: 'Summary', lines: [] }; doc.sections.unshift(sec); }
    const old = trim(sec.lines);
    const moodAt = old.findIndex((l) => /^\*\*Mood:\*\*/.test(l));
    let prose = trim(moodAt >= 0 ? old.slice(0, moodAt) : old), mood = moodAt >= 0 ? old[moodAt] : null;
    if (job.summary) prose = [tidy(job.summary)];
    if (job.mood) mood = `**Mood:** ${job.mood}${job.why ? ` — ${tidy(job.why)}` : ''}`;
    sec.lines = [...prose, ...(prose.length && mood ? [''] : []), ...(mood ? [mood] : [])];
  }
  // generated lines are merged in under ## Events (above ## Notes), so a day file always has the heading
  if (!find(doc, 'events')) {
    const at = doc.sections.findIndex((s) => s.name.toLowerCase() === 'summary');
    doc.sections.splice(at + 1, 0, { name: 'Events', lines: [] });
  }
  const notes = (job.notes || []).map(tidy).filter(Boolean);
  if (notes.length) {
    let sec = find(doc, 'notes');
    if (!sec) { sec = { name: 'Notes', lines: [] }; doc.sections.push(sec); }
    for (const n of notes) if (!sec.lines.some((l) => l.includes(n))) sec.lines.push(`- ${n}`);
  }
  return print(doc);
}

if (has('--status')) {
  const scope = opt('--status') && /^\d{4}(-\d{2})?$/.test(opt('--status')) ? opt('--status') : '';
  const days = require('./lib/store').days().filter((d) => d.startsWith(scope));
  const by = new Map();
  for (const d of days) {
    const m = by.get(d.slice(0, 7)) || by.set(d.slice(0, 7), { days: 0, done: 0, moods: 0 }).get(d.slice(0, 7));
    m.days++;
    let t = '';
    try { t = fs.readFileSync(path.join(DAILY, `${d}.md`), 'utf8'); } catch { /* no file */ }
    if (/^## Summary\s*$/m.test(t)) m.done++;
    if (/^\*\*Mood:\*\*/m.test(t)) m.moods++;
  }
  let total = 0, done = 0;
  for (const [month, m] of by) { total += m.days; done += m.done; if (scope || m.done) console.log(`${month}  ${m.done}/${m.days} days summarized${m.moods ? `, ${m.moods} with a mood` : ''}`); }
  console.log(`${done} of ${total} days have a summary${scope ? ` in ${scope}` : ''}.`);
  process.exit(0);
}

const jobs = [];
if (opt('--file')) {
  for (const [i, l] of fs.readFileSync(opt('--file'), 'utf8').split(/\r?\n/).entries()) {
    if (!l.trim()) continue;
    try { jobs.push({ ...JSON.parse(l), n: i + 1 }); } catch (e) { console.error(`${opt('--file')} line ${i + 1}: not JSON (${e.message})`); process.exit(1); }
  }
} else if (/^\d{4}-\d{2}-\d{2}$/.test(args[0] || '')) {
  const text = args[1] && !args[1].startsWith('--') ? args[1] : null;
  jobs.push({ day: args[0], summary: text, mood: opt('--mood'), why: opt('--why'), notes: args.flatMap((a, i) => (args[i - 1] === '--note' ? [a] : [])) });
}
if (!jobs.length) {
  console.error('Usage: node scripts/day-summary.js YYYY-MM-DD "summary" [--mood low --why "…"] [--note "…"] [--dry]\n       node scripts/day-summary.js --file days.jsonl\n       node scripts/day-summary.js --status [YYYY[-MM]]');
  process.exit(1);
}

let wrote = 0, bad = 0;
for (const job of jobs) {
  const where = job.n ? `line ${job.n}: ` : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(job.day || '')) { console.error(`${where}no day`); bad++; continue; }
  if (job.mood && !MOODS.includes(job.mood)) { console.error(`${where}${job.day}: mood "${job.mood}" isn't one of ${MOODS.join(', ')}`); bad++; continue; }
  if (typeof job.notes === 'string') job.notes = [job.notes];
  if (!job.summary && !job.mood && !(job.notes || []).length) { console.error(`${where}${job.day}: nothing to write`); bad++; continue; }
  const file = path.join(DAILY, `${job.day}.md`);
  let was = null;
  try { was = fs.readFileSync(file, 'utf8'); } catch { /* a day with no file yet */ }
  const text = apply(was, job);
  if (text === was) continue;
  if (dry) console.log(`--- ${job.day}\n${text}`);
  else { fs.mkdirSync(DAILY, { recursive: true }); fs.writeFileSync(file, text); }
  wrote++;
}
console.log(`${dry ? 'Would write' : 'Wrote'} ${wrote} day${wrote === 1 ? '' : 's'}${bad ? `; ${bad} not understood` : ''}.`);
process.exit(bad ? 1 : 0);
