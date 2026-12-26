#!/usr/bin/env node
// Tags: marks one piece of the archive as being about a person or a topic, with a comment (lib/tags.js has the
// file, meta/tags.jsonl, and what a tag holds; docs/tags.md says when to write one). A dossier reads as its
// hand-written file plus the person's tags (dossier.js), and lists such as compliments or what people said they
// want are made from tags, so a fact is written once, with the message it came from.
//
// Usage:
//   node scripts/tag.js jane-doe 2019-06-12 "Moved into the house on Elm Street." --kind event \
//        --match "got the keys" --quote "we got the keys today"
//         the record is the one on that day whose text holds the --match words; the --quote must be in it
//   node scripts/tag.js jane-doe 2019-06-12 "Starts at the bakery in July." --quote "they offered me the job"
//         without --match, the quote finds the record
//   node scripts/tag.js jane-doe 2019-06-12 "Was at the lake that weekend." --kind met
//         no --match and no --quote: a tag on the day, resting on no record (what the owner told you, a note)
//   node scripts/tag.js 2021-03-02 "Thinks tipping should be built into prices." --topic beliefs --kind position --match "…"
//         a list that isn't about a person: no name, a --topic
//   node scripts/tag.js --file tags.jsonl
//         many at once, one JSON object per line: { "person": "jane-doe", "day": "2019-06-12", "text": "…",
//         "kind": "event", "match": "…", "quote": "…" }, with "topic", "plugin", "by", "new": true or
//         "unanchored": true where needed. Each one refused is said with its reason; the rest are added.
//   node scripts/tag.js --list [--person x] [--topic x] [--kind x] [--from 2019 --to 2019-06] [--dropped] [--json]
//   node scripts/tag.js --render compliment [--person x] [--topic x] [--from …] [--to …]
//         a kind as a Markdown list: wants by person, positions by topic, the rest by year (a compliment led by
//         who said it)
//   node scripts/tag.js --drop <id> "why"            takes a tag back (it stays in the file, marked, with the reason)
//   node scripts/tag.js --rename <old-slug> <new-slug>    every tag on one person moves to another (two dossiers merged)
//   node scripts/tag.js --check                      finds every tag's record again; re-anchors the ones whose id moved
//
//   --kind      fact (the default), event, quote, said, want, met, compliment, position, or a word of your own
//   --match     words of the record's text: case, line breaks and curly or straight quotes don't matter. Refused
//               when no record of that day holds them, or several do (they are listed: give more words)
//   --plugin    look only in these plugins or families (discord,messenger); --only means the same
//   --quote     exact words from the record, checked against its text and refused, with the nearest text shown,
//               when they aren't there. What the dump shows (masked) and what the export has both count.
//   --unanchored   keep a --quote that rests on no record (the owner's own words to you); nothing vouches for it
//   --new       the person has no dossier or alias yet: take the slug as given
//   --by        who is writing (default: agent)
//   --dry       resolve, verify and print what would be written; write nothing (also for --check and --rename)
//   --ids       with --render: each line ends with its tag's id
//
// The person is a dossier slug, or anything that names one dossier: a canonical name, a handle or other alias from
// meta/aliases.json, a dossier's title. Tags are read from and written to the main checkout's meta/tags.jsonl,
// also from a worktree. Records are looked up in the store as it is (read the day with source-dump.js first,
// which brings it up to date); no export is read here.
'use strict';
const fs = require('fs');
const path = require('path');
const { MAIN } = require('./lib/paths');
const T = require('./lib/tags');

const BARE = ['list', 'check', 'dry', 'json', 'new', 'unanchored', 'dropped', 'ids'];
const argv = process.argv.slice(2);
const flags = {}, rest = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) { rest.push(a); continue; }
  const k = a.slice(2), next = argv[i + 1];
  flags[k] = !BARE.includes(k) && next !== undefined && !next.startsWith('--') ? (i++, next) : true;
}
const given = (k) => (flags[k] === undefined || flags[k] === true ? null : String(flags[k]));
const dry = Boolean(flags.dry);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// One tag on a few rows, for --list and for what was (or would be) written
function show(t) {
  const head = `${t.id || '(new)'}  ${t.day}  ${t.kind}  ${[t.person, t.topic && `#${t.topic}`].filter(Boolean).join(' ')}${t.dropped ? `  dropped: ${t.dropped.why}` : ''}`;
  const parts = [head];
  if (t.text) parts.push(`  ${t.text}`);
  if (t.quote) parts.push(`  "${t.quote}"`);
  parts.push(t.record ? `  on: ${t.record.plugin} ${JSON.stringify(t.record.id)} · ${t.record.time}${t.record.text ? ` · ${t.record.text}` : ''}` : '  on: no record');
  return parts.join('\n');
}

function main() {
  const person = () => (given('person') ? T.resolvePerson(given('person'), { allowNew: true }) : null);
  const range = { topic: given('topic'), kind: given('kind'), from: given('from'), to: given('to') };

  if (flags.list) {
    const tags = T.find(T.load(MAIN, { dropped: Boolean(flags.dropped) }), { person: person(), ...range });
    if (flags.json) return console.log(JSON.stringify(tags, null, 1));
    return console.log(tags.length ? tags.map(show).join('\n\n') : 'No tags.');
  }
  if (flags.render) {
    if (flags.render === true) throw new Error('--render needs a kind (compliment, want, position, …)');
    const text = T.render(String(flags.render), { person: person(), topic: range.topic, from: range.from, to: range.to, ids: Boolean(flags.ids) });
    return process.stdout.write(text || `No ${flags.render} tags.\n`);
  }
  if (flags.drop) {
    const id = given('drop'), why = rest.join(' ').trim();
    if (!id || !why) throw new Error('--drop <id> needs a note saying why');
    const t = T.load(MAIN, { dropped: true }).find((x) => x.id === id);
    if (!t) throw new Error(`No tag ${id} in ${T.TAGS_REL}`);
    if (t.dropped) return console.log(`${id} was already dropped: ${t.dropped.why}`);
    if (!dry) T.drop(MAIN, id, why, given('by') || 'agent');
    return console.log(`${dry ? 'would drop' : 'dropped'} ${id}  ${t.day}  ${t.kind}  ${t.person || t.topic}: ${t.text || t.quote}`);
  }
  if (flags.rename) {
    const from = given('rename'), to = rest[0];
    if (!from || !to) throw new Error('--rename <old-slug> <new-slug>');
    const n = dry ? T.find(T.load(MAIN, { dropped: true }), { person: from }).length : T.rename(MAIN, from, to);
    if (!T.people().slugs.has(to)) console.error(`note: ${to} has no dossier or alias yet`);
    return console.log(`${dry ? 'would move' : 'moved'} ${plural(n, 'tag')} from ${from} to ${to}`);
  }
  if (flags.check) {
    const r = T.check(MAIN, { dry });
    for (const { tag, to } of r.moved) console.log(`${dry ? 'would re-anchor' : 're-anchored'} ${tag.id} (${tag.person || tag.topic}, ${tag.day}): ${tag.record.plugin} ${JSON.stringify(tag.record.id)} → ${JSON.stringify(to.id)}${to.day !== tag.day ? `, now on ${to.day}` : ''}`);
    for (const t of r.lost) console.log(`lost ${t.id} (${t.person || t.topic}, ${t.day}): its record is not in the store: ${t.record.plugin} ${JSON.stringify(t.record.id)} · ${t.record.time} · ${t.record.text}`);
    for (const t of r.unquoted) console.log(`quote ${t.id} (${t.person || t.topic}, ${t.day}): its record no longer holds "${t.quote}"`);
    for (const t of r.unknown) console.log(`person ${t.id}: ${t.person} has neither a dossier nor an alias (tag.js --rename moves its tags)`);
    console.log(`${plural(r.tags, 'tag')}, ${r.anchored} on a record: ${r.ok} where they were, ${r.moved.length} ${dry ? 'to re-anchor' : 're-anchored'}, ${r.lost.length} lost${r.unquoted.length ? `, ${plural(r.unquoted.length, 'quote')} no longer found` : ''}${r.unknown.length ? `, ${r.unknown.length} on an unknown person` : ''}`);
    if (r.lost.length || r.unquoted.length) process.exitCode = 1;
    return;
  }

  // adding
  const jobs = [];
  if (given('file')) {
    for (const [i, l] of fs.readFileSync(given('file'), 'utf8').split(/\r?\n/).entries()) {
      if (!l.trim()) continue;
      try { jobs.push({ ...JSON.parse(l), n: i + 1 }); } catch (e) { throw new Error(`${given('file')} line ${i + 1}: not JSON (${e.message})`); }
    }
  } else if (rest.length) {
    // the name comes first unless the tag is on a topic alone: then the day does
    const named = !/^\d{4}-\d{2}-\d{2}$/.test(rest[0]);
    const [day, text] = named ? rest.slice(1) : rest;
    jobs.push({ person: named ? rest[0] : null, day, text, kind: given('kind'), topic: given('topic'), match: given('match'), quote: given('quote'), new: flags.new, unanchored: flags.unanchored });
  }
  if (!jobs.length) throw new Error('Usage: node scripts/tag.js <person> YYYY-MM-DD "comment" [--kind fact] [--match "…"] [--quote "…"] [--plugin a,b] [--topic x] [--by who] [--new] [--dry]\n       node scripts/tag.js --file tags.jsonl\n       node scripts/tag.js --list | --render <kind> | --drop <id> "why" | --rename <old> <new> | --check   (see the top of scripts/tag.js)');

  let done = 0, failed = 0;
  for (const job of jobs) {
    const where = `${job.n ? `line ${job.n}: ` : ''}${job.person || (job.topic ? `#${job.topic}` : '?')} ${job.day || '?'}`;
    try {
      const { tag, found, notes } = T.prepare({ ...job, plugin: job.plugin || job.only || given('plugin') || given('only'), by: job.by || given('by'), kind: job.kind || given('kind'), new: job.new || flags.new });
      // one at a time, so the next of a file is checked against it (the same tag twice in one file is refused)
      const [written] = dry ? [tag] : T.add(MAIN, [tag]);
      for (const n of notes) console.error(`${where}: note: ${n}`);
      console.log(show(written));
      // (for one tag, where its record is, as its dossier line will say)
      if (found && jobs.length === 1) { const o = T.origin(written); console.log(`  in: ${[o.label, o.cite].filter(Boolean).join(' — ')}`); }
      done++;
    } catch (e) {
      if (!e.refused) throw e;
      failed++;
      console.error(`${where}: refused: ${e.message}`);
    }
  }
  console.log(`${dry ? 'would add' : 'added'} ${plural(done, 'tag')}${dry ? '' : ` to ${path.join(MAIN, T.TAGS_REL)}`}${failed ? `; ${failed} refused (see above)` : ''}`);
  if (failed) process.exitCode = 1;
}

try { main(); } catch (e) { console.error(e.refused || !process.env.SOULDOX_DEBUG ? e.message : e.stack); process.exit(1); }
