#!/usr/bin/env node
// Open questions for the owner, answered from the viewer's Questions page (#/questions), which opens each one on
// the page it's about. For an agent that isn't sure of something while working on the archive: a caption or label
// that looks wrong from the surrounding context, a name it can't place, a date that doesn't add up. Ask here
// instead of listing questions at the end of a chat, then pick the answers up on the next pass.
//
// Questions live in the main checkout's meta/questions.md (see lib/questions.js), also from a worktree, so the
// viewer shows them straight away.
//
// Usage:
//   node scripts/ask.js "Is the Jane here Jane Doe?" --page 2019-06-09 [--quote "Messenger: Jane"] \
//        [--photo <Immich asset id>]... [--options "yes|no|someone else"] [--batch "2019-06 rollup"]
//   node scripts/ask.js --file questions.jsonl     one {"text","page","quote","photos","options","batch"} per line
//   node scripts/ask.js --list [open|answered|resolved|dropped|all] [--batch X] [--page P] [--from 2019 --to 2019-06] [--json]
//   node scripts/ask.js --applied <id> "what changed and where"     marks it resolved
//   node scripts/ask.js --drop <id> "why it no longer matters"
//   node scripts/ask.js --reopen <id>
//
// --page takes a date (2019-06-09), a month (2019-06), a year, p/<dossier-slug>, or a path in the archive.
// --list defaults to answered: the ones waiting to be applied.
'use strict';
const fs = require('fs');
const path = require('path');
const { MAIN } = require('./lib/paths');
const Q = require('./lib/questions');

const argv = process.argv.slice(2);
const flags = {}, rest = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) { rest.push(a); continue; }
  const k = a.slice(2), next = argv[i + 1];
  const takes = !['json'].includes(k) && next !== undefined && !next.startsWith('--');
  const v = takes ? (i++, next) : true;
  if (k === 'photo') (flags.photos = flags.photos || []).push(v); else flags[k] = v;
}

const ROOT = MAIN;
const print = (q) => {
  const parts = [`${q.id}  ${q.status.padEnd(8)}  ${q.path}${q.batch ? `  [${q.batch}]` : ''}`, `  Q: ${q.text.replace(/\n/g, '\n     ')}`];
  if (q.quote) parts.push(`  on: ${q.quote}`);
  for (const p of q.photos) parts.push(`  photo: ${p}`);
  if (q.answer !== null) parts.push(`  A (${q.answeredBy}, ${q.answeredAt}): ${q.answer.replace(/\n/g, '\n     ')}`);
  for (const a of q.applied) parts.push(`  applied: ${a}`);
  return parts.join('\n');
};
// the date or slug a question is about, for --from/--to
const when = (q) => (q.path.match(/(\d{4}(?:-\d{2}){0,2})\.md$/) || [])[1] || '';

function main() {
  if (flags.list) {
    const status = flags.list === true ? 'answered' : flags.list;
    const page = flags.page ? Q.pageRef(flags.page)?.path : null;
    const qs = Q.load(ROOT).filter((q) => (status === 'all' || q.status === status)
      && (!flags.batch || q.batch === flags.batch) && (!page || q.path === page)
      && (!flags.from || (when(q) && when(q) >= String(flags.from))) && (!flags.to || (when(q) && when(q).slice(0, String(flags.to).length) <= String(flags.to))));
    if (flags.json) return console.log(JSON.stringify(qs, null, 1));
    console.log(qs.length ? qs.map(print).join('\n\n') : `No ${status === 'all' ? '' : `${status} `}questions${flags.batch ? ` in "${flags.batch}"` : ''}.`);
    return;
  }
  for (const [flag, status] of [['applied', 'resolved'], ['drop', 'dropped'], ['reopen', 'open']]) {
    if (!flags[flag]) continue;
    const id = String(flags[flag]), note = rest.join(' ').trim();
    if (status !== 'open' && !note) throw new Error(`--${flag} <id> needs a note saying ${status === 'resolved' ? 'what changed' : 'why'}`);
    const q = Q.setStatus(ROOT, id, status, note || null, flags.by);
    if (!q) throw new Error(`No question ${id}`);
    return console.log(`${id} → ${status}`);
  }
  let items;
  if (flags.file) {
    items = fs.readFileSync(String(flags.file), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  } else {
    const text = rest.join(' ').trim();
    if (!text || !flags.page) throw new Error('Give the question and --page (see the usage at the top of scripts/ask.js)');
    items = [{ text, page: flags.page, quote: flags.quote, photos: flags.photos, options: flags.options, batch: flags.batch }];
  }
  for (const it of items) if (flags.batch && !it.batch) it.batch = flags.batch;
  const added = Q.add(ROOT, items.map((it) => ({ ...it, by: it.by || flags.by })));
  console.log(`asked ${added.length} in ${path.join(ROOT, Q.QUESTIONS_REL)}`);
  for (const q of added) console.log(`  ${q.id}  ${q.path}  ${q.text.slice(0, 80)}`);
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
