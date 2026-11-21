#!/usr/bin/env node
// Print the full raw content for a period across sources, for reading before writing summaries and dossiers.
// Read-only.
//
// Usage:
//   node scripts/source-dump.js 2009-07            # one month
//   node scripts/source-dump.js 2008               # whole year
//   node scripts/source-dump.js 2009-07 --days     # the month's days first (citations left off), then the sources
//   node scripts/source-dump.js 2009-07 --days-only
//   node scripts/source-dump.js 2009-07-14 --days-only   # one day as it reads
//   node scripts/source-dump.js 2009-07 --days-only --cites=netflix,google/Fit   # only the day lines those sources wrote
//   node scripts/source-dump.js 2009-07 --only=messenger,twitter
//   node scripts/source-dump.js 2024 --all          # also the records too many to read (most Twitter likes)
//   node scripts/source-dump.js 2019-06-23 --only=photos --all --ids   # one day; --ids adds each entry's locator
//   node scripts/source-dump.js 2009-07 --flat      # every message line with its date and sender (for scripts)
//   node scripts/source-dump.js 2009-07 --fresh     # re-read the exports rather than the saved records
//
// Every source is a plugin (sources/*.js; docs/plugins.md): those with dump: 'thread' print as conversations,
// those with 'posts' as entries on their days. --only takes plugin ids (or a family, like messenger). Sources whose
// day lines already carry their full content (Netflix, Amazon, Calendar, YouTube…) have no dump; --days prints
// those lines. Links fetch-links.js has read get their title and description after them. Times are shown on the
// owner's clock: config.timezone, or the zone config.timezones gives for that date (lib/local-time.js).
//
// Conversations are printed to be read in as few words as possible: a heading per day, then "HH:MM Sender: text",
// with "^" for the sender when it's the same as the line above. --flat prints "YYYY-MM-DD HH:MM Sender: text" on
// every line instead, which is what the search index and orbit.js parse.
//
// --days prints each day as it reads: the day file's lines (what someone wrote or changed) together with the
// lines generated from the sources, which stand in no file (lib/days.js). It is the way to read a day; the files
// in timeline/daily/ alone are not.
//
// Records are read from the archive's store (lib/store.js; a few seconds instead of a minute), which is made
// again whenever an export, the config or the kit's code changes.

const { dumpRecords, withPluginFlags } = require('./lib/plugins');
// only the plugins it prints; the days are made from every plugin's lines
withPluginFlags((p) => p.dump || process.argv.includes('--days') || process.argv.includes('--days-only'));
const { loadStore: loadLinks, annotate } = require('./lib/links');
const { DATA } = require('./lib/paths');
const { localStamp, localMidnight } = require('./lib/local-time');

const args = process.argv.slice(2);
const period = args[0];
if (!/^\d{4}(-\d{2}){0,2}$/.test(period || '')) {
  console.error('Usage: node scripts/source-dump.js YYYY[-MM[-DD]] [--days|--days-only] [--cites=a,b] [--only=a,b] [--all] [--ids] [--flat] [--fresh]');
  process.exit(1);
}
const has = (flag) => args.includes(flag);
const onlyArg = args.find(a => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;
const want = s => !ONLY || ONLY.has(s);
const flat = has('--flat');

const firstDay = period.length === 4 ? `${period}-01-01` : period.length === 7 ? `${period}-01` : period;
const nextDay = (() => {
  const d = new Date(`${firstDay}T00:00:00Z`);
  if (period.length === 4) d.setUTCFullYear(d.getUTCFullYear() + 1);
  else if (period.length === 7) d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
})();
const start = localMidnight(firstDay), end = localMidnight(nextDay);
const inRange = ms => ms >= start && ms < end;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dow = day => DOW[new Date(`${day}T12:00:00Z`).getUTCDay()];
const out = [];
const print = line => out.push(line);
// A line inside a message that starts like one of this file's headings (an AI's "### Summary") gets a space in
// front, so neither a reader nor a script takes it for the start of a day or a conversation.
const entry = (line, links) => annotate(line, links).replace(/\n(?=#{2,4} )/g, '\n ');

// ---- the day files, without their citations ----
// --cites keeps only the lines citing those sources, named as rollup-status.js names them (the folder under _raw/)
const citesArg = args.find(a => a.startsWith('--cites='));
const CITES = citesArg ? new Set(citesArg.slice(8).split(',')) : null;
if (has('--days') || has('--days-only')) {
  const { sourceKey } = require('./lib/rollup-rules');
  const cited = l => [...l.matchAll(/\*Source: ([^*]+)\*/g)].some(m => CITES.has(sourceKey(m[1])));
  // each day as it reads: its day file together with the lines generated from the sources (lib/days.js)
  const store = require('./lib/store');
  const days = store.days().filter(d => d.startsWith(period));
  print(`# Days: ${days.length} for ${period} (each day's file with its generated lines; "— *Source: …*" left off each line${CITES ? `; only lines from ${[...CITES].join(', ')}` : ''})`);
  for (const day of days) {
    const lines = [];
    for (const l of store.dayText(day).split(/\r?\n/)) {
      if (!l.trim() || /^# \d{4}-\d{2}-\d{2}\s*$/.test(l) || /^## Events\s*$/.test(l)) continue;
      if (CITES && !cited(l)) continue;
      lines.push(/^## /.test(l) ? `${l.slice(3).trim()}:` : l.replace(/\s+—\s+\*Source: [^*]*\*\s*$/, ''));
    }
    if (lines.length) print(`\n## ${day} ${dow(day)}\n${lines.join('\n')}`);
  }
  if (!has('--days-only')) print(`\n# Full sources for ${period} (local time)`);
}

// ---- the sources ----
if (!has('--days-only')) {
  const { threads, posts } = dumpRecords(inRange, want, { all: has('--all'), ids: has('--ids'), from: start, to: end, fresh: has('--fresh') });
  const LINKS = loadLinks(DATA);

  const byDay = {};   // day → [{ms, line}]
  for (const p of posts) {
    const { day, time } = localStamp(p.ms);
    (byDay[day] ||= []).push({ ms: p.ms, line: `[${time}] ${p.text}` });
  }
  for (const day of Object.keys(byDay).sort()) {
    print(`\n## ${day}${flat ? '' : ` ${dow(day)}`}`);
    for (const { line } of byDay[day].sort((a, b) => a.ms - b.ms)) print(entry(line, LINKS));
  }

  for (const t of threads) t.msgs.sort((a, b) => a.ms - b.ms);
  threads.sort((a, b) => a.msgs[0].ms - b.msgs[0].ms || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  if (threads.length && !flat) print('\n(In conversations, "^" is the same sender as the line above.)');
  for (const t of threads) {
    print(`\n### ${t.title} — ${t.msgs.length} messages`);
    let day = null, last = null, run = 0;
    for (const m of t.msgs) {
      const s = localStamp(m.ms);
      if (flat) { print(entry(`${s.day} ${s.time} ${m.author}: ${m.text}`, LINKS)); continue; }
      if (s.day !== day) { day = s.day; last = null; print(`#### ${day} ${dow(day)}`); }
      // the sender again after ten lines of "^", so a reader who starts partway down is never far from a name
      const same = m.author === last && run < 10;
      run = same ? run + 1 : 0;
      last = m.author;
      print(entry(`${s.time} ${same ? '^' : `${m.author}:`} ${m.text}`, LINKS));
    }
  }
}

process.stdout.write(`${out.join('\n')}\n`);
