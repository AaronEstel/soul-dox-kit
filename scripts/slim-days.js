#!/usr/bin/env node
// Takes out of the day files every line a plugin generates anyway. Day lines used to be written into
// timeline/daily/ by the parsers; now a day is read as its file plus the lines generated from the store
// (lib/days.js), so a line still exactly as its plugin makes it today only repeats what reading the day produces.
// After this a day file holds what someone wrote or changed: lines with a summary, hand-written events, notes.
//
// For each day file, every event line that is byte for byte a line one of the plugins generates for that day is
// removed, and the result is CHECKED: the day must read with exactly the same lines as before (every non-blank
// row, events and everything else). Where it wouldn't, the lines needed to make it so stay in the file and the
// case is counted (--list prints each). That happens when a line left in the file stands for a removed one, so it
// wouldn't be generated:
// another line holding its label, or citing the same file for a source whose days count as done once cited. A day
// that already read differently from its file is checked against how it reads. A file left with nothing but its
// "# date" and "## Events" headings is deleted: the day still reads in full.
//
// Usage: node scripts/slim-days.js            what would be removed (nothing is written)
//        node scripts/slim-days.js --apply    do it
//        node scripts/slim-days.js --list     also print each line that has to stay
// Run it in a worktree of the data repo and look at the result before merging. Running it again finds nothing more.

const fs = require('fs');
const path = require('path');
const { withPluginFlags, correctedEntries, unS } = require('./lib/plugins');
withPluginFlags();
const { DAILY } = require('./lib/paths');
const store = require('./lib/store');
const days = require('./lib/days');

const args = process.argv.slice(2);
const apply = args.includes('--apply'), list = args.includes('--list');
const num = (n) => Number(n).toLocaleString('en-US');

const rows = (t) => (t || '').split(/\r?\n/).filter((l) => l.trim());
const count = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) || 0) + 1); return m; };
const less = (a, b) => { const out = []; for (const [k, n] of a) for (let i = b.get(k) || 0; i < n; i++) out.push(k); return out; };
// where a line stands in a text as whole rows (it may run over several), or -1
function at(text, line) {
  for (let i = text.indexOf(line); i >= 0; i = text.indexOf(line, i + 1)) {
    const end = i + line.length;
    if ((i === 0 || text[i - 1] === '\n') && (end === text.length || text[end] === '\n' || text.startsWith('\r\n', end))) return i;
  }
  return -1;
}
function without(text, lines) {
  for (const l of lines) {
    const i = at(text, l);
    if (i < 0) continue;
    let end = i + l.length;
    if (text.startsWith('\r\n', end)) end += 2; else if (text[end] === '\n') end += 1;
    text = text.slice(0, i) + text.slice(end);
  }
  return text;
}
const onlyHeadings = (day, text) => { const r = rows(text); return r.length <= 2 && r.every((l, i) => l.trim() === [`# ${day}`, '## Events'][i]); };

// ---- the days as they read now, and what each file could lose
const t0 = Date.now();
store.syncDays();
const all = store.days();
const target = new Map(all.map((d) => [d, count(rows(store.dayText(d)))]));
const state = new Map();   // day -> { orig, cands: [{ plugin, line, key, cites, also, out, why }] }
const differs = [];
let bytesBefore = 0, fileCount = 0;
for (const f of fs.existsSync(DAILY) ? fs.readdirSync(DAILY).sort() : []) {
  if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(f)) continue;
  const day = f.slice(0, 10);
  const orig = fs.readFileSync(path.join(DAILY, f), 'utf8');
  fileCount++; bytesBefore += Buffer.byteLength(orig);
  // a day that already reads differently from its file (a line generated since the parsers last wrote, a count a
  // newer export updates): it is checked against how it reads now, and listed
  const own = count(rows(orig)), reads = target.get(day) || new Map();
  if (less(own, reads).length || less(reads, own).length) differs.push({ day, extra: less(reads, own), missing: less(own, reads) });
  let rest = orig;
  const cands = [];
  for (const g of days.storedLines(day)) {
    if (at(rest, g.line) < 0) continue;
    rest = without(rest, [g.line]);   // one copy in the file per generated line
    cands.push({ ...g, out: true, why: null });
  }
  if (cands.length) state.set(day, { orig, cands });
}

// ---- remove, check every day, put back what's needed, until every day reads as before
const slimmed = (s) => without(s.orig, s.cands.filter((c) => c.out).map((c) => c.line));
const hooked = new Set([...days.plugins().values()].filter((p) => p.present).map((p) => p.id));
let hookedBack = false, passes = 0, failing = [];
for (;;) {
  passes++;
  const over = new Map();
  for (const [day, s] of state) { const text = slimmed(s); if (text !== s.orig) over.set(day, onlyHeadings(day, text) ? null : text); }
  const view = days.fileView(over);
  failing = [];
  for (const day of all) {
    const m = days.mergeDay(day, view);
    const now = count(rows(m.text)), want = target.get(day);
    const missing = less(want, now), extra = less(now, want);
    if (missing.length || extra.length) failing.push({ day, missing, extra, m });
  }
  if (!failing.length) break;
  let progress = false;
  const keepLine = (c, why) => { if (c.out) { c.out = false; c.why = why; progress = true; } };
  for (const f of failing) {
    const { day } = f;
    const s = state.get(day);
    if (!s || !s.cands.some((c) => c.out)) continue;   // nothing of this day's to put back: another day's doing
    // put back what the difference points at and look again, a few times over: one line put back can show that
    // another was leaning on it too
    let { missing, extra } = f;
    for (let round = 0; round < 12 && (missing.length || extra.length) && s.cands.some((c) => c.out); round++) {
      const before = s.cands.filter((c) => c.out).length;
      // a removed line that didn't come back: something left in the file stands for it
      for (const c of s.cands) if (missing.includes(c.line.split('\n')[0])) keepLine(c, 'a line left in the file stands for it');
      // a line that shows up new: a removed line was standing for it
      for (const g of days.storedLines(day).filter((g) => extra.includes(g.line.split('\n')[0]))) {
        for (const c of s.cands) {
          // by its label or whole text, its file's citation, a seenAs text, or as the "corrected" form of it (a
          // line with anything in brackets matches others that differ only there)
          if (c.line.includes(g.key) || (g.cites && c.line.includes(g.cites)) || (g.also || []).some((a) => c.line.includes(a))
            || (g.whole && c.out && c.line.includes('[') && correctedEntries(c.line).some((re) => re.test(unS(g.key))))) keepLine(c, `it stands for another line (${g.plugin})`);
        }
      }
      // nothing the difference points at: all of the day's lines stay
      if (s.cands.filter((c) => c.out).length === before) for (const c of s.cands) keepLine(c, 'the day read differently without its lines');
      const text = slimmed(s);
      if (text === s.orig) over.delete(day); else over.set(day, onlyHeadings(day, text) ? null : text);
      const now = count(rows(days.mergeDay(day, view).text)), want = target.get(day);
      missing = less(want, now); extra = less(now, want);
    }
  }
  // days that still differ with nothing of their own to put back: a present() hook looked at another day's file
  if (!progress && !hookedBack) {
    hookedBack = true;
    for (const s of state.values()) for (const c of s.cands) if (hooked.has(c.plugin)) keepLine(c, 'its plugin looks at other days\' files');
  }
  if (!progress || passes > 20) break;
}

// ---- report
const per = new Map();   // plugin -> { removed, kept }
const tally = (id) => per.get(id) || per.set(id, { removed: 0, kept: 0 }).get(id);
let removedBytes = 0, deleted = 0, changedFiles = 0;
const stays = [];
for (const [day, s] of state) {
  for (const c of s.cands) {
    if (c.out) { tally(c.plugin).removed++; } else { tally(c.plugin).kept++; stays.push({ day, ...c }); }
  }
  const text = slimmed(s);
  if (text === s.orig) continue;
  changedFiles++;
  const gone = onlyHeadings(day, text);
  removedBytes += Buffer.byteLength(s.orig) - (gone ? 0 : Buffer.byteLength(text));
  if (gone) deleted++;
  if (apply && !failing.length) { if (gone) fs.unlinkSync(path.join(DAILY, `${day}.md`)); else fs.writeFileSync(path.join(DAILY, `${day}.md`), text); }
}
const totals = [...per.values()].reduce((a, b) => ({ removed: a.removed + b.removed, kept: a.kept + b.kept }), { removed: 0, kept: 0 });
const made = new Map(store.all('SELECT plugin, coalesce(sum(n), 0) AS n FROM gen_days GROUP BY plugin').map((r) => [r.plugin, r.n]));
console.log(`${'source'.padEnd(20)} ${'generates'.padStart(9)} ${'removed'.padStart(8)} ${'must stay'.padStart(9)} ${'other'.padStart(7)}   (other: its line stands in a file changed, or is recorded another way)`);
for (const id of [...new Set([...made.keys(), ...per.keys()])].sort((a, b) => (tally(b).removed - tally(a).removed) || (a < b ? -1 : 1))) {
  const t = tally(id), n = made.get(id) || 0;
  if (!n && !t.removed && !t.kept) continue;
  console.log(`${id.padEnd(20)} ${num(n).padStart(9)} ${num(t.removed).padStart(8)} ${num(t.kept).padStart(9)} ${num(Math.max(0, n - t.removed - t.kept)).padStart(7)}`);
}
console.log(`\n${num(fileCount)} day files, ${num(bytesBefore)} bytes. ${apply && !failing.length ? 'Removed' : 'Would remove'} ${num(totals.removed)} lines (${num(removedBytes)} bytes, leaving ${num(bytesBefore - removedBytes)}) from ${num(changedFiles)} files, ${num(deleted)} of them deleted (nothing else in them).`);
console.log(`${num(totals.kept)} lines exactly as generated have to stay in their files${stays.length && !list ? ' (--list prints them)' : ''}. Checked ${num(all.length)} days in ${passes} pass${passes === 1 ? '' : 'es'}, ${Math.round((Date.now() - t0) / 1000)} s.`);
if (stays.length) {
  const why = count(stays.map((s) => s.why));
  for (const [w, n] of why) console.log(`  ${num(n)} stay because ${w}`);
  if (list) for (const s of stays) console.log(`  ${s.day} [${s.plugin}] ${s.line.split('\n')[0].slice(0, 160)}`);
}
if (differs.length) console.log(`${differs.length} days read differently from their files before this (${differs.reduce((n, u) => n + u.extra.length, 0)} generated lines the files lack, ${differs.reduce((n, u) => n + u.missing.length, 0)} file lines shown updated); they are checked against how they read${list ? ':' : ' (--list prints them)'}`);
for (const u of list ? differs : []) {
  console.log(`  ${u.day}`);
  for (const l of u.extra) console.log(`    + ${l.slice(0, 160)}`);
  for (const l of u.missing) console.log(`    - ${l.slice(0, 160)}`);
}
if (failing.length) {
  console.error(`\n${failing.length} days would still read differently, so nothing was written:`);
  for (const f of failing.slice(0, 20)) console.error(`  ${f.day}: ${f.missing.length} lines lost (${(f.missing[0] || '').slice(0, 100)}), ${f.extra.length} new (${(f.extra[0] || '').slice(0, 100)})`);
  process.exitCode = 1;
} else if (!apply) console.log('\nNothing was written. --apply does it.');
