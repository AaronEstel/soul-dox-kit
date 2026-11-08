#!/usr/bin/env node
// Print the full raw content for a period across sources, for reading before writing summaries and dossiers.
// Read-only.
//
// Usage:
//   node scripts/source-dump.js 2009-07            # one month
//   node scripts/source-dump.js 2008               # whole year
//   node scripts/source-dump.js 2009-07 --only=messenger,twitter
//   node scripts/source-dump.js 2024 --all          # also the records too many to read (most Twitter likes)
//   node scripts/source-dump.js 2019-06-23 --only=photos --all --ids   # one day; --ids adds each entry's locator
//
// Every source is a plugin (sources/*.js; docs/plugins.md): those with dump: 'thread' print as conversations,
// those with 'posts' as entries on their days. --only takes plugin ids (or a family, like messenger). Sources whose
// day lines already carry their full content (Netflix, Amazon, Calendar, YouTube…) have no dump; read the daily
// files for those. Links fetch-links.js has read get their title and description after them. Times are shown in
// config.timezone.

const { dumpRecords, withPluginFlags } = require('./lib/plugins');
withPluginFlags();
const { loadStore: loadLinks, annotate } = require('./lib/links');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

const period = process.argv[2];
if (!/^\d{4}(-\d{2}){0,2}$/.test(period || '')) {
  console.error('Usage: node scripts/source-dump.js YYYY[-MM[-DD]] [--only=a,b] [--all] [--ids]');
  process.exit(1);
}
const onlyArg = process.argv.find(a => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;
const want = s => !ONLY || ONLY.has(s);

const start = new Date(`${period.length === 4 ? `${period}-01-01` : period.length === 7 ? `${period}-01` : period}T00:00:00-05:00`).getTime();
const end = (() => {
  const d = new Date(start);
  if (period.length === 4) d.setUTCFullYear(d.getUTCFullYear() + 1);
  else if (period.length === 7) d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
})();
const inRange = ms => ms >= start && ms < end;

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});
function stamp(ms) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}

const byDay = {};   // day → [{ms, line}]
const { threads: pt, posts } = dumpRecords(inRange, want, { all: process.argv.includes('--all'), ids: process.argv.includes('--ids') });
for (const p of posts) {
  const { day, time } = stamp(p.ms);
  (byDay[day] ||= []).push({ ms: p.ms, line: `[${time}] ${p.text}` });
}
const threads = pt.map(t => ({
  title: t.title,
  msgs: t.msgs.map(m => { const { day, time } = stamp(m.ms); return { ms: m.ms, line: `${day} ${time} ${m.author}: ${m.text}` }; }),
}));

const LINKS = loadLinks(DATA);
for (const day of Object.keys(byDay).sort()) {
  console.log(`\n## ${day}`);
  for (const { line } of byDay[day].sort((a, b) => a.ms - b.ms)) console.log(annotate(line, LINKS));
}
for (const t of threads.sort((a, b) => a.msgs[0].ms - b.msgs[0].ms)) {
  console.log(`\n### ${t.title} — ${t.msgs.length} messages`);
  for (const { line } of t.msgs.sort((a, b) => a.ms - b.ms)) console.log(annotate(line, LINKS));
}
