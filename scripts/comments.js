#!/usr/bin/env node
// Reader comments for agents: what the owner left from the viewer about a page, a line of a day, a raw record or
// a passage (lib/comments.js has the file, meta/comments.md, and its syntax). `source-dump.js <period> --days`
// already prints a period's open comments beside what they are about; this lists them by themselves (for a
// dossier or a doc, which no dump prints) and marks one applied.
//
// Usage:
//   node scripts/comments.js --list [open|resolved|all] [--from 2019 --to 2019-06] [--page P] [--json]
//   node scripts/comments.js --resolve <id> "what changed and where"     sets Status: resolved, adds a Reply: line
//   node scripts/comments.js --reopen <id>
//
// --page takes a date (2019-06-09), a month (2019-06), a year, p/<dossier-slug>, or a path in the archive.
// --from and --to keep the comments on dated pages (days, months, years) in that range. --list defaults to open.
// --by names who resolved it in the Reply line (default: claude).
//
// The file read and written is the main checkout's meta/comments.md, also when this is run from a worktree of the
// data repo (as ask.js does for questions): that is where the viewer puts what the owner writes.
'use strict';
const { MAIN: DATA } = require('./lib/paths');
const C = require('./lib/comments');
const { pageRef } = require('./lib/questions');

const argv = process.argv.slice(2);
const flags = {}, rest = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) { rest.push(a); continue; }
  const k = a.slice(2), next = argv[i + 1];
  const takes = !['json'].includes(k) && next !== undefined && !next.startsWith('--');
  flags[k] = takes ? (i++, next) : true;
}

// One comment, with what it is about under it
const print = (c) => {
  const parts = [`${c.id}  ${c.status.padEnd(8)}  ${c.path}`];
  const t = c.target;
  if (t && t.line) parts.push(`  line${t.line.origin ? ` (${t.line.origin})` : ''}: ${t.line.text}`);
  if (t && t.record) parts.push(`  record: ${[t.record.plugin ? `${t.record.plugin} ${JSON.stringify(t.record.id)}` : t.record.kind, t.record.time == null ? null : C.timeOut(t.record.time), t.record.text].filter(Boolean).join(' · ')}`);
  if (t && t.quote) parts.push(`  quote: ${t.quote}`);
  parts.push(`  C (${c.user}, ${c.at}): ${c.text.replace(/\n/g, '\n     ')}`);
  for (const r of c.replies) parts.push(`  reply: ${r}`);
  return parts.join('\n');
};
// the date a comment's page is about, for --from/--to
const when = (c) => (c.path.match(/(\d{4}(?:-\d{2}){0,2})\.md$/) || [])[1] || '';
const today = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

function main() {
  if (flags.list) {
    const status = flags.list === true ? 'open' : flags.list;
    if (!['open', 'resolved', 'all'].includes(status)) throw new Error('--list takes open, resolved or all');
    const page = flags.page ? pageRef(flags.page) : null;
    if (flags.page && !page) throw new Error(`Not a page: ${flags.page}`);
    const cs = C.list(DATA).reverse().filter((c) => (status === 'all' || c.status === status) && (!page || c.path === page.path)
      && (!flags.from || (when(c) && when(c) >= String(flags.from))) && (!flags.to || (when(c) && when(c).slice(0, String(flags.to).length) <= String(flags.to))));
    if (flags.json) return console.log(JSON.stringify(cs, null, 1));
    return console.log(cs.length ? cs.map(print).join('\n\n') : `No ${status === 'all' ? '' : `${status} `}comments${flags.page ? ` on ${page.path}` : ''}.`);
  }
  for (const [flag, status] of [['resolve', 'resolved'], ['reopen', 'open']]) {
    if (!flags[flag]) continue;
    const id = String(flags[flag]), note = rest.join(' ').trim();
    if (flags[flag] === true) throw new Error(`--${flag} needs the comment's id (comments.js --list shows them)`);
    if (status === 'resolved' && !note) throw new Error('--resolve <id> needs a note saying what changed and where');
    const before = C.list(DATA).find((c) => c.id === id);
    if (!before) throw new Error(`No comment ${id} in ${C.COMMENTS_REL}`);
    if (before.status === status && !note) return console.log(`${id} is already ${status}`);
    C.setStatus(DATA, id, status, note ? `${note} (${flags.by && flags.by !== true ? flags.by : 'claude'}, ${today()})` : null);
    return console.log(`${id} → ${status}`);
  }
  throw new Error('Usage: comments.js --list [open|resolved|all] [--from …] [--to …] [--page …] [--json]\n       comments.js --resolve <id> "what changed and where"\n       comments.js --reopen <id>');
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
