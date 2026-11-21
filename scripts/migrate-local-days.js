#!/usr/bin/env node
// One-time move of the timeline from UTC days to the owner's local days.
//
// Until this kit version, plugins put each record on its UTC date and stamped timed lines with UTC [HH:MM]. Now a
// day and its clock times follow where the owner was (config.timezone, config.timezones by residence, config.trips;
// lib/local-time.js). This rewrites what earlier runs wrote, source by source:
//   - a line exactly as a plugin wrote it (rendered again here the old way, on its UTC day) is removed, and the
//     plugin's lines are written fresh on their local days;
//   - a line a rollup or a person has since edited is kept. If it has a [HH:MM] time and cites the plugin's
//     folder, it moves to its local day with its local time; an edited line without a time stays on its day (the
//     plugin's fresh line is then added only if that day lacks one under the same label);
//   - hand-written lines and everything outside ## Events are untouched.
// Run it in a worktree of the data repo, look at the diff (it prints what moved), then merge. Run every source
// that has an export; plugins whose export is missing are skipped and keep their UTC lines.
//
// This is for a timeline whose day files the parsers wrote into, and it writes the plugins' lines back into them
// (the one script that still does: write() in lib/plugins.js). Run it BEFORE slim-days.js. A timeline already
// slimmed has nothing to move but lines someone changed, and its generated lines are on local days as it is.
//
// Usage: node scripts/migrate-local-days.js [--only gmail,texts] [--quiet]

const fs = require('fs');
const path = require('path');
const { findPlugins, withPluginFlags, context, readRecords, render, write } = require('./lib/plugins');
const { useUtc, localStamp } = require('./lib/local-time');
const { DATA } = require('./lib/paths');

withPluginFlags();
const args = process.argv.slice(2);
const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7) || (args.includes('--only') ? args[args.indexOf('--only') + 1] : '');
const quiet = args.includes('--quiet');
const DAILY = path.join(DATA, 'timeline', 'daily');
const TIMED = /^- \[(\d{2}):(\d{2})\] /;
// A day file as pieces: each "- " entry with any lines that continue it (a tweet with paragraphs), and every other
// line on its own. Joined with "\n" they give the file back.
function entries(text) {
  const rows = text.split('\n'), out = [];
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].startsWith('- ')) { out.push(rows[i]); continue; }
    let j = i + 1;
    while (j < rows.length && !rows[j].startsWith('- ') && !rows[j].startsWith('#')) j++;
    while (j > i + 1 && rows[j - 1].trim() === '') j--;   // blank lines before the next section aren't the entry's
    out.push(rows.slice(i, j).join('\n'));
    i = j - 1;
  }
  return out;
}
// lines compared without their source note (some day files keep a line without it)
const bare = (l) => l.replace(/ — \*Source:.*$/, '').trimEnd();
const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

const folders = (p, ctx) => {
  const f = typeof p.folder === 'function' ? p.folder(ctx) : p.folder;
  return (Array.isArray(f) ? f : f ? [f] : []).map((x) => `*Source: _raw/${String(x).replace(/\/$/, '')}/`);
};

function readDay(day) { const f = path.join(DAILY, `${day}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; }
function writeDay(day, text) {
  const f = path.join(DAILY, `${day}.md`);
  // a day left with no lines at all goes; one with notes or other sections stays
  if (!/^- /m.test(text) && !/^## (?!Events)/m.test(text)) { if (fs.existsSync(f)) fs.unlinkSync(f); return; }
  fs.writeFileSync(f, text);
}
// insert lines at the end of ## Events (creating the day if needed)
function addLines(day, lines) {
  let text = readDay(day) || `# ${day}\n\n## Events\n`;
  const rows = text.split('\n');
  let i = rows.findIndex((l) => l.trim() === '## Events');
  if (i < 0) { rows.splice(1, 0, '', '## Events'); i = 2; }
  let j = i + 1;
  while (j < rows.length && !/^## /.test(rows[j])) j++;
  while (j > i + 1 && rows[j - 1].trim() === '') j--;
  rows.splice(j, 0, ...lines);
  text = rows.join('\n');
  writeDay(day, text.endsWith('\n') ? text : `${text}\n`);
}

const ctx = context();
const plugins = [...findPlugins().values()].filter((p) => (!only || only.split(',').includes(p.id)) && (!p.detect || p.detect(ctx)));
// lines already on local time in this run (converted, or freshly written): never converted again by another
// plugin whose folder overlaps (several cite old-devices/)
const done = new Set();
const totals = { removed: 0, kept: 0, moved: 0, added: 0, replaced: 0 };
const movedSamples = [];
for (const p of plugins) {
  const t0 = Date.now();
  let rs;
  try { rs = readRecords(p, ctx); } catch (e) { console.error(`${p.id}: skipped (${e.message})`); continue; }
  useUtc(true);
  const old = render(p, rs, ctx);
  useUtc(false);
  const fresh = render(p, rs, ctx);
  const cites = folders(p, ctx);
  const byLabel = (p.dedupe || 'label') === 'label';
  const labelCache = new Map(), lineCache = new Map();
  const freshLines = (d) => { if (!lineCache.has(d)) lineCache.set(d, new Set((fresh.get(d) || []).map((x) => bare(x.line)))); return lineCache.get(d); };
  const freshLabels = (d) => { if (!labelCache.has(d)) labelCache.set(d, new Set((fresh.get(d) || []).map((x) => x.src.label).filter(Boolean))); return labelCache.get(d); };
  let removed = 0, kept = 0, moved = 0, unchanged = 0, skipped = 0;
  const moves = new Map();   // new day -> lines
  // every day the plugin wrote on, plus every day citing its folder (edited lines can be anywhere)
  const days = new Set(old.keys());
  if (cites.length) for (const f of fs.readdirSync(DAILY)) { const t = fs.readFileSync(path.join(DAILY, f), 'utf8'); if (cites.some((c) => t.includes(c))) days.add(f.slice(0, 10)); }
  for (const day of days) {
    const text = readDay(day);
    if (text == null) continue;
    const wrote = new Set((old.get(day) || []).map((x) => bare(x.line)));
    const same = new Set((fresh.get(day) || []).map((x) => bare(x.line)));   // unchanged by the move: left where it is
    let changed = false;
    // the plugin's fresh lines for this day by label, with their local times
    const freshTime = new Map();
    for (const x of fresh.get(day) || []) { const t = x.line.match(TIMED); if (t && x.src.label && !freshTime.has(x.src.label)) freshTime.set(x.src.label, `${t[1]}:${t[2]}`); }
    const out = entries(text).flatMap((l) => {
      if (!l.startsWith('- ')) return [l];
      if (done.has(bare(l))) return [l];
      if (wrote.has(bare(l))) { if (same.has(bare(l))) { unchanged++; return [l]; } removed++; changed = true; return []; }
      // a line exactly as the plugin now writes it on the day before or after (the old render differed only by
      // drift since it was written): it just changes day, and the fresh write puts it there
      if (!freshLines(day).has(bare(l)) && (freshLines(shiftDay(day, -1)).has(bare(l)) || freshLines(shiftDay(day, 1)).has(bare(l)))) { removed++; changed = true; return []; }
      const mine = cites.some((c) => l.includes(c));
      if (!mine) return [l];
      const m = l.match(TIMED);
      if (!m) {
        // An edited line without a time (a rollup's description of a day's messages) whose label the plugin no
        // longer has on this day, but does on the day before, follows its records there
        const lab = (l.match(/^- \*\*([^*]+)\*\*/) || [])[1];
        const prev = shiftDay(day, -1);
        if (byLabel && lab && !freshLabels(day).has(lab) && freshLabels(prev).has(lab)) {
          (moves.get(prev) || moves.set(prev, []).get(prev)).push(l); done.add(bare(l));
          if (movedSamples.length < 12) movedSamples.push(`${day} → ${prev}: ${l.slice(0, 140)}`);
          moved++; changed = true; return [];
        }
        kept++; return [l];
      }
      const ms = Date.parse(`${day}T${m[1]}:${m[2]}:00Z`);
      const s = localStamp(ms);
      // An edited line that sums up a UTC day's worth of a conversation, and that the plugin still has under the
      // same label on this day (most of a UTC day is the same local day), stays here with the local time of the
      // day's first record; one whose records all fall on another local day moves there.
      const label = (l.match(/^- \[\d{2}:\d{2}\] \*\*([^*]+)\*\*/) || [])[1];
      if (s.day !== day && label && freshTime.has(label)) {
        const line = l.replace(TIMED, `- [${freshTime.get(label)}] `);
        done.add(bare(line)); kept++; if (line !== l) changed = true; return [line];
      }
      const line = l.replace(TIMED, `- [${s.time}] `);
      done.add(bare(line));
      if (s.day === day) { kept++; if (line !== l) changed = true; return [line]; }
      (moves.get(s.day) || moves.set(s.day, []).get(s.day)).push(line);
      if (movedSamples.length < 12) movedSamples.push(`${day} → ${s.day}: ${line.slice(0, 140)}`);
      moved++; changed = true; return [];
    });
    if (changed) writeDay(day, out.join('\n'));
  }
  for (const [day, lines] of moves) addLines(day, lines);
  // a day that already has an edited line of this plugin's under a label (a rollup's description of the old UTC
  // grouping, now moved) doesn't also get the bare fresh line for that label
  // (only for plugins that write one line per label a day, like a conversation's messages; not for ones whose
  // lines share a label, like tweets)
  for (const [day, items] of byLabel ? fresh : []) {
    const text = readDay(day);
    if (!text) continue;
    const labels = text.split('\n').filter((l) => l.startsWith('- ') && cites.some((c) => l.includes(c)));
    if (!labels.length) continue;
    const keep = items.filter((x) => !x.src.label || !labels.some((l) => l.includes(`**${x.src.label}**`)));
    skipped += items.length - keep.length;
    fresh.set(day, keep);
  }
  // dedupe 'file' plugins skip a day that cites their export at all; here a day can cite it through a line kept
  // in place while its other lines were taken out, so fresh lines are matched one by one instead
  for (const xs of fresh.values()) for (const x of xs) { done.add(bare(x.line)); delete x.cites; }
  const res = write(fresh, { present: p.present });
  totals.removed += removed; totals.kept += kept; totals.moved += moved; totals.added += res.added; totals.replaced += res.replaced;
  if (!quiet) console.log(`${p.id}: ${unchanged} unchanged; removed ${removed} as written, re-wrote ${res.added}${res.replaced ? ` (+${res.replaced} replaced)` : ''}; moved ${moved} edited timed lines; ${skipped} fresh lines left out beside an edited one; kept ${kept} edited lines in place (${Date.now() - t0} ms)`);
}
console.log(`\nAll: removed ${totals.removed}, re-wrote ${totals.added}, moved ${totals.moved}, kept ${totals.kept} edited lines in place.`);
if (movedSamples.length) console.log(`Some moves:\n  ${movedSamples.join('\n  ')}`);
