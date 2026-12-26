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
//   node scripts/source-dump.js 2009-07 --days --comments=all   # resolved comments too; --no-comments: none
//   node scripts/source-dump.js 2009-07 --days --no-tags        # without the period's tags (lib/tags.js)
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
// in timeline/daily/ alone are not. Under each day's heading comes a line "(around the day: …)" with what no source
// wrote down (lib/context.js): holidays, the weather where the owner lived, the moon and sky, and an estimate of
// when they were up, from the first and last things they did. --news adds the day's headlines; --no-context
// leaves the line off.
//
// Records are read from the archive's store (lib/store.js; a few seconds instead of a minute), which is made
// again whenever an export, the config or the kit's code changes.
//
// The owner's open comments (meta/comments.md, left from the viewer; lib/comments.js) are printed beside what
// they are about, each on a line of its own that starts "> comment <id> (who, date)":
//   - indented under a day line, for a comment on that line, on words in it, or on one of its records when the
//     record itself isn't printed further down;
//   - indented under a message or a post in the sources, for a comment on that record;
//   - at the top of a day, for comments on the day as a whole and ones whose line is no longer there;
//   - at the top of the dump, for comments on the period's monthly or yearly summary.
// Apply them, then `comments.js --resolve <id> "what changed and where"`. --flat never prints any.
//
// With the days come the period's tags (tag.js), each on a line "> tag (who, kind): the comment" in the same
// places: under the message or post it rests on, under the day line of its conversation when the message isn't
// printed, at the top of its day when it rests on no record. They show what is already tagged, so a pass over
// the period doesn't tag it twice.

const P = require('./lib/plugins');
const { dumpRecords, withPluginFlags } = P;
// only the plugins it prints; the days are made from every plugin's lines
withPluginFlags((p) => p.dump || process.argv.includes('--days') || process.argv.includes('--days-only'));
const { loadStore: loadLinks, annotate } = require('./lib/links');
const { DATA, MAIN } = require('./lib/paths');
const { localStamp, localMidnight } = require('./lib/local-time');

const args = process.argv.slice(2);
const period = args[0];
if (!/^\d{4}(-\d{2}){0,2}$/.test(period || '')) {
  console.error('Usage: node scripts/source-dump.js YYYY[-MM[-DD]] [--days|--days-only] [--cites=a,b] [--only=a,b] [--all] [--ids] [--flat] [--fresh] [--news] [--no-context] [--comments=all|--no-comments] [--no-tags]');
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

// ---- the owner's comments on the period ----
// What was left in the viewer about this period's days and summaries (lib/comments.js), to print beside what it
// is about. None with --flat (scripts read that line for line) or --no-comments; resolved ones only with
// --comments=all. With no comment and no tag in the period, nothing here adds or changes a line of the output.
//
// The period's tags (lib/tags.js: what is already marked as being about a person or a topic) go the same way,
// with the days only: each as "> tag (who, kind): the comment" under the message or day line it rests on, or at
// the top of its day when it rests on no record. Here a tag is carried as a comment would be ({ id, page, target }
// with the tag itself as `tag`), so one placing serves both. --no-tags leaves them out.
const WITH_DAYS = has('--days') || has('--days-only');
const notes = (() => {
  const none = { any: false, days: new Map(), summaries: [] };
  if (flat) return none;
  const C = require('./lib/comments');
  const every = args.includes('--comments=all');
  const days = new Map(), summaries = new Map();   // day -> comments; a summary's path -> comments (oldest first)
  // the main checkout's comments, also from a worktree: the viewer writes the owner's there
  for (const c of has('--no-comments') ? [] : C.list(MAIN).reverse()) {
    if (!every && c.status !== 'open') continue;
    const day = (c.page.match(/^d\/(\d{4}-\d{2}-\d{2})$/) || [])[1];
    if (day && day.startsWith(period)) (days.get(day) || days.set(day, []).get(day)).push(c);
    else if (c.page === `m/${period}` || c.page === `y/${period}` || (period.length === 4 && c.page.startsWith(`m/${period}-`))) (summaries.get(c.path) || summaries.set(c.path, []).get(c.path)).push(c);
  }
  let T = null;
  if (WITH_DAYS && !has('--no-tags')) {
    T = require('./lib/tags');
    for (const tag of T.find(T.load(MAIN), { from: period, to: period })) {
      // its record as the store has it now (an id that moved with a newer export is followed), and from that the
      // day line it belongs under: the one labelled with the record's conversation
      const at = tag.record ? T.locate(tag) : null;
      const record = at ? { plugin: at.plugin, id: at.r.id, time: Number.isFinite(at.r.time) ? at.r.time : at.r.day, text: C.snippet(C.recordWords(at.r, at.raw)) } : null;
      const line = at && at.r.thread ? { text: `**${P.scrub(at.r.thread)}**`, origin: at.plugin } : null;
      (days.get(tag.day) || days.set(tag.day, []).get(tag.day)).push({ id: `tag:${tag.id}`, tag, lost: Boolean(tag.record) && !at, page: `d/${tag.day}`, target: record ? { record, ...(line ? { line } : {}) } : null });
    }
  }
  if (!days.size && !summaries.size) return none;
  // the year's own summary before its months'
  return { any: true, C, T, every, days, summaries: [...summaries].sort((a, b) => (a[0].includes('/yearly/') ? 0 : 1) - (b[0].includes('/yearly/') ? 0 : 1) || (a[0] < b[0] ? -1 : 1)) };
})();
// (a tag printed right under its message needs no word on what it rests on; elsewhere `about` says)
const told = (c, about = '') => (c.tag ? notes.T.brief(c.tag, about === true ? `${notes.T.aboutText(c.tag)}${c.lost ? ' (not found in the current exports)' : ''}`.trim() : '') : notes.C.brief(c, about));

let dumped = null;
const dump = () => (dumped ||= dumpRecords(inRange, want, { all: has('--all'), ids: has('--ids'), from: start, to: end, fresh: has('--fresh') }));

// A comment on a record goes under that record where the sources part prints it. The record is looked up in the
// store (by its id while that still fits, else by its time and text: lib/comments.js), then the line it printed
// as is the one at that moment, in that conversation, from that sender, with those words.
const withRecord = new Set();   // the ids of the comments placed that way
const gone = new Set();         // and of those whose record the store no longer has
if (notes.any && !has('--days-only')) {
  const { C } = notes;
  const mine = [...notes.days.values()].flat().filter((c) => c.target && c.target.record && c.target.record.plugin);
  const plugins = mine.length ? P.findPlugins() : null, ctx = mine.length ? P.context() : null;
  const prints = (p) => (p.dump && typeof p.dump === 'object' ? Object.values(p.dump).some(Boolean) : /^(thread|posts)$/.test(p.dump || ''));
  const narrow = (list, test) => { const some = list.filter(test); return some.length ? some : list; };
  for (const c of mine) {
    const t = c.target.record, p = plugins.get(t.plugin);
    if (!p || !prints(p) || !(want(p.id) || (p.family && want(p.family))) || (p.detect && !p.detect(ctx))) continue;
    const { threads, posts } = dump();
    const at = Number.isFinite(t.time) ? t.time : /^\d{4}-\d{2}-\d{2}$/.test(t.time || '') ? Date.parse(`${t.time}T12:00:00Z`) : null;
    const from = at ?? localMidnight(c.page.slice(2));
    let records;
    try { records = P.savedRecords(p, ctx, { from, to: at == null ? from + 864e5 : from + 1 }); } catch { continue; }
    const hit = C.resolveRecord(t, records.map((r) => ({ plugin: p.id, id: r.id, time: Number.isFinite(r.time) ? r.time : r.day, text: C.recordWords(r, P.recordText(r)) })),
      (id) => (plugins.get(id) || {}).identity === 'content');
    if (!hit) { gone.add(c.id); continue; }
    const r = records[hit.index], ms = Number.isFinite(r.time) ? r.time : Date.parse(`${r.day}T12:00:00Z`);
    const mode = (p.dump && typeof p.dump === 'object' ? p.dump[r.kind] : p.dump) || false;
    let found = [];
    if (mode === 'thread') found = narrow(threads.filter((th) => th.title === (r.thread || p.name || p.id)).flatMap((th) => th.msgs.filter((m) => m.ms === ms)), (m) => m.author === (r.author || '?'));
    else if (mode === 'posts') found = posts.filter((x) => x.ms === ms);
    if (r.text) found = narrow(found, (x) => x.text.includes(r.text));
    if (!found.length) continue;
    (found[0].comments ||= []).push(c);
    withRecord.add(c.id);
  }
}

// Comments on the period's own summary come first
if (notes.any) {
  for (const [rel, cs] of notes.summaries) {
    print(`# Comments on ${rel}: ${cs.length}${notes.every ? '' : ' open'}`);
    for (const c of cs) print(`> ${told(c, notes.C.aboutText(c))}`);
    if (WITH_DAYS) print('');
  }
  // without the days there is nowhere to put a comment on a day or one of its lines
  const unseen = WITH_DAYS ? 0 : [...notes.days.values()].flat().filter((c) => !withRecord.has(c.id)).length;
  if (unseen) print(`# ${unseen} ${notes.every ? '' : 'open '}comment${unseen === 1 ? ' on a day or one of its lines is' : 's on days and their lines are'} not shown here: add --days, or run comments.js --list ${notes.every ? 'all' : 'open'} --from ${period} --to ${period}`);
}

// ---- the day files, without their citations ----
// --cites keeps only the lines citing those sources, named as rollup-status.js names them (the folder under _raw/)
const citesArg = args.find(a => a.startsWith('--cites='));
const CITES = citesArg ? new Set(citesArg.slice(8).split(',')) : null;
if (WITH_DAYS) {
  const { sourceKey } = require('./lib/rollup-rules');
  const cited = l => [...l.matchAll(/\*Source: ([^*]+)\*/g)].some(m => CITES.has(sourceKey(m[1])));
  // each day as it reads: its day file together with the lines generated from the sources (lib/days.js)
  const store = require('./lib/store');
  const days = store.days().filter(d => d.startsWith(period));
  // A day's comments, each where it belongs: under the line it is about (by that line's place among the day's
  // "- " rows, as the store numbers them), or at the top of the day when it is about the day as a whole or its
  // line is no longer there. Ones already under their record in the sources are left to that.
  const placeOnDay = (day, rows, cs) => {
    const { C } = notes;
    const about = (c) => `${C.aboutText(c)}${gone.has(c.id) ? ' (not found in the current exports)' : ''}`;
    const top = [], under = new Map();
    let lines = null;
    for (const c of cs) {
      if (withRecord.has(c.id)) continue;
      const line = c.target && c.target.line;
      if (line && !lines) {
        let origin = new Map();
        try { origin = new Map(store.all('SELECT n, origin FROM d.lines WHERE day = ?', day).map((r) => [r.n, r.origin])); } catch { /* the plugins go unnamed */ }
        lines = rows.filter((l) => l.startsWith('- ')).map((l, n) => ({ text: C.lineOf(l), origin: origin.get(n) || null }));
      }
      const hit = line ? C.resolveLine(line, lines) : null;
      // a tag says which record it rests on, since it isn't printed under it here
      if (c.tag) { if (hit) (under.get(hit.index) || under.set(hit.index, []).get(hit.index)).push(`  > ${told(c, true)}`); else top.push(`> ${told(c, true)}`); continue; }
      if (hit) (under.get(hit.index) || under.set(hit.index, []).get(hit.index)).push(`  > ${told(c, about(c))}`);
      else top.push(`> ${told(c, [line ? `on a line that is no longer there, "${line.text}"` : '', about(c)].filter(Boolean).join(', '))}`);
    }
    return { top, under };
  };
  // What was around each day (lib/context.js), on a line under its heading: holidays, the weather where the owner
  // lived, the moon and sky, and when they seem to have been up. Left off with --cites (a look at new material
  // only) and --no-context; --news adds the day's headlines.
  const X = CITES || has('--no-context') ? null : require('./lib/context');
  const around = (day) => {
    if (!X) return '';
    let c;
    try { c = X.dayContext(day, { withNews: has('--news') }); } catch (e) { return ''; }
    const text = X.line(c);
    return `${text ? `\n(around the day: ${text})` : ''}${c.news ? `\n(in the news: ${X.headlines(c.news).join('; ')})` : ''}`;
  };
  print(`# Days: ${days.length} for ${period} (each day's file with its generated lines; "— *Source: …*" left off each line${CITES ? `; only lines from ${[...CITES].join(', ')}` : ''})`);
  // (a comment can be on a day that has nothing else any more)
  for (const day of notes.days.size && !CITES ? [...new Set([...days, ...notes.days.keys()])].sort() : days) {
    const rows = (store.dayText(day) || '').split(/\r?\n/);
    const mine = notes.days.get(day);
    const { top, under } = mine ? placeOnDay(day, rows, mine) : { top: [], under: null };
    const lines = [...top];
    let n = 0, shown = 0, waiting = null;   // waiting: a line's comments, held until the rows that continue it are out
    for (const l of rows) {
      const bullet = l.startsWith('- ') ? n++ : -1;
      if (waiting && !/^\s+\S/.test(l)) { lines.push(...waiting); waiting = null; }
      if (!l.trim() || /^# \d{4}-\d{2}-\d{2}\s*$/.test(l) || /^## Events\s*$/.test(l)) continue;
      if (CITES && !cited(l)) continue;
      lines.push(/^## /.test(l) ? `${l.slice(3).trim()}:` : l.replace(/\s+—\s+\*Source: [^*]*\*\s*$/, ''));
      shown++;
      if (under && under.has(bullet)) waiting = under.get(bullet);
    }
    if (waiting) lines.push(...waiting);
    if (lines.length && (shown || !CITES)) print(`\n## ${day} ${dow(day)}${around(day)}\n${lines.join('\n')}`);
  }
  if (!has('--days-only')) print(`\n# Full sources for ${period} (local time)`);
}

// ---- the sources ----
if (!has('--days-only')) {
  const { threads, posts } = dump();
  const LINKS = loadLinks(DATA);

  const byDay = {};   // day → [{ms, line, comments}]
  for (const p of posts) {
    const { day, time } = localStamp(p.ms);
    (byDay[day] ||= []).push({ ms: p.ms, line: `[${time}] ${p.text}`, comments: p.comments });
  }
  for (const day of Object.keys(byDay).sort()) {
    print(`\n## ${day}${flat ? '' : ` ${dow(day)}`}`);
    for (const { line, comments } of byDay[day].sort((a, b) => a.ms - b.ms)) {
      print(entry(line, LINKS));
      for (const c of comments || []) print(`  > ${told(c)}`);
    }
  }

  for (const t of threads) t.msgs.sort((a, b) => a.ms - b.ms);
  threads.sort((a, b) => a.msgs[0].ms - b.msgs[0].ms || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  if (threads.length && !flat) print('\n(In conversations, "^" is the same sender as the line above.)');
  for (const t of threads) {
    // (a heading can carry an identifier too: a mail thread named for an address)
    print(`\n### ${flat ? t.title : P.scrub(t.title)} — ${t.msgs.length} messages`);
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
      // (and after a comment, so "^" never points across one)
      if (m.comments) { for (const c of m.comments) print(`  > ${told(c)}`); last = null; }
    }
  }
}

process.stdout.write(`${out.join('\n')}\n`);
