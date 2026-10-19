#!/usr/bin/env node
// Puts old documents (config.documents: folders of .doc, .docx, .rtf, .odt, .pdf and .txt files under _raw/) on
// the timeline from the history they keep about themselves (lib/documents.js):
//   **Document created: name**   the day it was begun (its own creation time, or a creation time the copy kept),
//                                when that's a different day from its last save
//   **Document saved: name**     the day of its last save, unless the timeline already cites the file (or its folder)
//                                or the journals reader covers it
//   **Document comments: name**  comments left in it, one line per day, with their text
//   **Document edits: name**     tracked insertions and deletions, one line per day
// PDFs get no "created" line: their creation time is when the publisher made the file. A summary added after a
// line's bold label later is kept on re-runs (lib/daily-insert.js dedupes on the label).
//
// Usage: node scripts/parse-documents.js [--dry]

const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const { DATA } = require('./lib/paths');
const { insertDaily, findRaw } = require('./lib/daily-insert');
const { loadDocuments } = require('./lib/documents');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');

const dry = process.argv.includes('--dry');
const RAW = findRaw();
const DAILY = path.join(DATA, 'timeline', 'daily');

const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
const day = ms => localDay.format(new Date(ms));
const pretty = new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, year: 'numeric', month: 'short', day: 'numeric' });
const when = ms => pretty.format(new Date(ms));
const utcDay = ms => new Date(ms).toISOString().slice(0, 10);
const hhmm = ms => new Date(ms).toISOString().slice(11, 16);
const FORMAT = { doc: 'Word document', docx: 'Word document', rtf: 'RTF document', odt: 'OpenDocument text', pdf: 'PDF', txt: 'text file' };
const num = n => n.toLocaleString('en-US');
const hours = m => (m >= 90 ? `about ${num(Math.round(m / 60))} hours` : `${m} minutes`) + ' of editing';
const preview = t => { const s = t.replace(/\s+/g, ' ').trim(); return s.length > 140 ? `${s.slice(0, 140).replace(/\s+\S*$/, '')}…` : s; };
const quote = s => `"${s.replace(/\s+/g, ' ').trim().slice(0, 160)}"`;

// what the timeline already cites, to leave hand-written entries alone
const cited = new Set();
const dayText = new Map();
for (const f of fs.existsSync(DAILY) ? fs.readdirSync(DAILY) : []) {
  const text = fs.readFileSync(path.join(DAILY, f), 'utf8');
  dayText.set(f.slice(0, 10), text);
  for (const m of text.matchAll(/Source: _raw\/([^*]+?)\s*\*/g)) for (const s of m[1].split(/;\s*_raw\//)) cited.add(s.trim());
}
const isCited = rel => cited.has(rel) || [...cited].some(c => c.endsWith('/') && rel.startsWith(c));
const mentions = (d, doc) => (dayText.get(d) || '').includes(doc.rel) || (dayText.get(d) || '').includes(`**Document saved: ${doc.name}**`);

const docs = loadDocuments(RAW);
const byDay = {};
const add = (ms, line) => (byDay[utcDay(ms)] ||= []).push({ ms, line: redactDeadnames(maskPII(line)) });
const startedStems = new Set();
let n = { created: 0, saved: 0, comments: 0, edits: 0 };

// oldest first; of two begun together, the one last saved earlier is the original
const begunDay = d => day(d.started || d.fileSaved);
for (const doc of docs.sort((a, b) => begunDay(a).localeCompare(begunDay(b)) || a.fileSaved - b.fileSaved)) {
  const src = ` — *Source: _raw/${doc.rel}*`;
  const where = doc.folder ? ` (${doc.folder})` : '';
  const counts = [doc.revisions > 1 && `${num(doc.revisions)} saves`, doc.editMinutes && hours(doc.editMinutes), doc.words && `${num(doc.words)} words`].filter(Boolean);
  const stem = `${doc.folder}/${doc.name.replace(/\.[^.]+$/, '').toLowerCase()}`;

  if (doc.started && day(doc.started) !== day(doc.fileSaved)) {
    const key = `${stem}|${day(doc.started)}`;   // a .docx saved from the same-named .rtf keeps its creation time
    const first = !startedStems.has(key);
    startedStems.add(key);
    if (first && !mentions(utcDay(doc.started), doc)) {
      const how = doc.started === doc.created ? "the document's own properties" : 'the file system';
      add(doc.started, `- [${hhmm(doc.started)}] **Document created: ${doc.name}**${where}: ${FORMAT[doc.format]}, last saved ${when(doc.fileSaved)}${counts.length ? ` (${counts.join(', ')})` : ''}. Time from ${how}${src}`);
      n.created++;
    }
  }
  if (!doc.journal && !isCited(doc.rel)) {
    const begun = doc.started && day(doc.started) !== day(doc.fileSaved) ? `, begun ${when(doc.started)}` : '';
    add(doc.fileSaved, `- [${hhmm(doc.fileSaved)}] **Document saved: ${doc.name}**${where}: ${FORMAT[doc.format]}${begun}${counts.length ? `; ${counts.join(', ')}` : ''}: ${quote(preview(doc.text))}${src}`);
    n.saved++;
  }
  // comments and tracked changes, a line per kind per day (the author is named when there's more than one)
  const authors = new Set(doc.changes.map(c => c.author).filter(Boolean));
  const groups = new Map();
  for (const c of doc.changes) {
    if (!c.ms) continue;
    const k = `${c.type === 'comment' ? 'comments' : 'edits'}|${utcDay(c.ms)}`;
    (groups.get(k) || groups.set(k, []).get(k)).push(c);
  }
  for (const [k, cs] of groups) {
    const kind = k.split('|')[0];
    cs.sort((a, b) => a.ms - b.ms);
    const items = cs.map(c => `${c.type === 'delete' ? 'deleted ' : c.type === 'insert' ? 'inserted ' : ''}${quote(c.text)}${authors.size > 1 && c.author ? ` (${c.author})` : ''}`);
    add(cs[0].ms, `- [${hhmm(cs[0].ms)}] **Document ${kind}: ${doc.name}** (${cs.length}): ${items.join('; ')}${src}`);
    n[kind] += 1;
  }
}

const r = insertDaily(byDay, { dry });
if (dry) for (const [d, xs] of Object.entries(byDay).sort()) for (const x of xs) console.log(d, x.line.slice(0, 260));
console.log(`${docs.length} documents: ${n.created} created, ${n.saved} saved, ${n.comments} comment and ${n.edits} edit lines; ${r.added} lines added (${r.created} new day files)${dry ? ' [dry run]' : ''}`);
