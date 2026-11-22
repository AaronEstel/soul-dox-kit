// Reader comments: corrections and context the owner leaves from the viewer, for agents to apply. A comment is
// about a page, and may point at one thing on it: a line of a day, a raw record behind a line (one message, one
// photo, one purchase), or a passage (the words selected in a summary, a dossier, a day line).
//
// Stored in <archive>/meta/comments.md, plain markdown so a person or an agent can read it. One "## " heading per
// comment:
//
//   ## 2026-11-21 14:03:11 — jane on [2019-06-09](timeline/daily/2019-06-09.md)
//   Status: open                      open | resolved
//   Line (messenger): [14:02] **Messenger: Sam Lee** (12 messages)
//   Record: messenger "inbox/samlee_1/message_1.json:41" · 2019-06-09T18:02:33.000Z · see you at six then
//   Quote: the words selected
//
//   The comment, in markdown.
//   Reply: what changed and where (claude, 2026-11-22)
//
// Line, Record and Quote are optional and only read from the lines right under the heading (up to the first
// blank line), so a comment whose own text starts with one of those words is still just text. A comment with
// none of them is about the whole page, which is all there was before.
//
//   Line     the day line as it read then: its first row, without the "- " and the citation, cut at 300
//            characters. "(plugin)" names the source plugin that generates it; a line the day file holds has none.
//            A line is known again by its text, else by its bold label (lines change: a rollup adds a summary,
//            a count grows; the label stays), else by how it starts when it has no label.
//   Record   plugin, the record's id in quotes, its time (UTC; a date alone for a record with only a day) and how
//            its text starts, masked like any line. Ids that are positions in an export move when a newer export
//            arrives (plugins with identity: 'content'), so a record is taken by its id only while its time and
//            text still match, and is otherwise looked for by plugin, time and text. A record from one of the
//            viewer's own readers (a mailbox, a folder) has no plugin or id: "Record: mbox · 14:02 · Subject…".
//            A Record comes with the Line it was opened from.
//   Quote    the words selected, on one line, cut at 300 characters. With a Line: part of that line.
//
// The file is edited in place (a status changed, a reply added), never written out again whole, so whatever a
// person or an agent wrote by hand stays byte for byte.
'use strict';
const fs = require('fs');
const path = require('path');
const { pageId } = require('./questions');

const COMMENTS_REL = 'meta/comments.md';
// What a new file starts with (templates/data-repo/meta/comments.md is the same text). A file that still starts
// with exactly what the kit wrote before comments could point at something (OLD_HEADERS: the viewer's text and
// the template's) gets this in its place the first time a comment with a Line, Record or Quote is added, so the
// file explains what it now holds. A header someone has edited is left alone.
const HEADER = `# Reader comments

Corrections and context left from the web viewer (the kit's \`ui/\`). One entry per comment: the heading
gives the time, the reader, and the page it was left on; \`Status:\` is \`open\` or \`resolved\`. A comment
about one thing on the page says which, on the lines right under \`Status:\`:

- \`Line: …\` a line of a day as it read then (\`Line (plugin): …\` when a source plugin generates it). Its
  bold label finds it again after its text has changed.
- \`Record: plugin "id" · time · how its text starts\` one raw record behind that line: a message, a post,
  a purchase. Found again by its id while the time and text still match, else by its time and text.
- \`Quote: …\` the words selected: a sentence of a summary, a bullet of a dossier, part of a day line.

Agents: the kit's \`scripts/source-dump.js <period> --days\` prints a period's open comments beside what
they are about, and \`scripts/comments.js --list open\` lists them (\`--page\` for one page, such as a
dossier). After applying one, run \`comments.js --resolve <id> "what changed and where"\`: it sets
\`Status: resolved\` and adds a \`Reply:\` line (the same edit made by hand works too). Readers can also
resolve, reopen and reply from the viewer.
`;
const OLD_HEADERS = [`# Reader comments

Corrections and context left from the web viewer (\`ui/\`). One entry per comment: the heading
gives the time, the reader, and the page it was left on; \`Status:\` is \`open\` or \`resolved\`.

Agents: before working on a page, check here for open comments about it. After applying one,
change its \`Status: open\` to \`Status: resolved\` and add a line starting with \`Reply:\` saying
what changed (and where). Readers can also resolve or reopen comments from the viewer.
`, `# Reader comments

Corrections and context left from the web viewer (the kit's \`ui/\`). One entry per comment: the heading
gives the time, the reader, and the page it was left on; \`Status:\` is \`open\` or \`resolved\`.

Agents: before working on a page, check here for open comments about it. After applying one, change its
\`Status: open\` to \`Status: resolved\` and add a line starting with \`Reply:\` saying what changed (and where).
`];

const HEAD_RE = /^## (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) — (.+?) on \[([^\]]*)\]\(([^)]+)\)\s*$/;
const FIELD_RE = /^(Status|Line|Record|Quote)(?: \(([^)]*)\))?:\s?(.*)$/;
const LINE_MAX = 300, QUOTE_MAX = 300, SNIPPET_MAX = 120;

const file = (root) => path.join(root, COMMENTS_REL);
const safeUser = (u) => String(u).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'user';
const commentId = (at, user) => `${at.replace(/\D/g, '')}-${safeUser(user)}`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------------------------- what a comment is about
// A day's row as a Line holds it: without the "- " and the citation (what the store's index of lines keeps too)
const lineOf = (row) => oneLine(String(row).split('\n')[0].replace(/^- /, '').replace(/\s+—\s+\*Source: [^*]*\*\s*$/, '')).slice(0, LINE_MAX).trim();
// its bold label, as annotate.js reads it
const labelOf = (line) => (String(line).match(/^(?:- )?(?:\[\d{1,2}:\d{2}\] )?\*\*([^*]+)\*\*/) || [])[1] || null;

// How a record's text starts, for a Record line: masked like a day line (identifiers, former names), since the
// records themselves are the unmasked originals. Both sides of a comparison are made here, from the same 400
// characters, so they come out alike.
let scrubber = null;
function snippet(text) {
  const s = oneLine(String(text ?? '').slice(0, 400));
  if (!s) return '';
  scrubber ||= require('./plugins').scrub;
  return oneLine(scrubber(s)).slice(0, SNIPPET_MAX);
}
// The text a record is known by: its own words, else what readers show for it (an attachment's marker, a line)
const recordWords = (r, shown) => (typeof r.text === 'string' && r.text.trim() ? r.text : shown || '');

// A record's time in the file: UTC for a moment, the day for a record with only a day, a reader's own label
// ("14:02") for a record without a plugin; "-" when there is none
const timeOut = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : oneLine(t).replace(/ · /g, ' ') || '-');
const timeIn = (s) => (s === '-' || s === '' ? null : /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(s) && Number.isFinite(Date.parse(s)) ? Date.parse(s) : s);
const sameTime = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? a === b : String(a ?? '') === String(b ?? ''));

function recordOut(r) {
  const head = r.plugin ? `${r.plugin}${r.id != null ? ` ${JSON.stringify(String(r.id))}` : ''}` : r.kind || 'record';
  return `${head} · ${timeOut(r.time)}${r.text ? ` · ${r.text}` : ''}`;
}
function recordIn(value) {
  // (the id is quoted, so it may hold anything; the time never holds " · ")
  const m = value.match(/^([\w.-]+)(?:\s+("(?:[^"\\]|\\.)*"))?\s+·\s+(.*?)(?:\s+·\s+(.*))?$/);
  if (!m) return { time: null, text: oneLine(value) };
  const out = {};
  if (m[2]) { out.plugin = m[1]; try { out.id = JSON.parse(m[2]); } catch { out.id = m[2].slice(1, -1); } } else out.kind = m[1];
  return { ...out, time: timeIn(m[3].trim()), text: oneLine(m[4] || '') };
}

// 'record' | 'passage' | 'line' | 'page'
const kindOf = (t) => (!t ? 'page' : t.record ? 'record' : t.quote ? 'passage' : t.line ? 'line' : 'page');

// What came in from outside (the viewer's request) as a target, or null. Throws on what can't be one.
function cleanTarget(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('A comment\'s target is an object');
  const out = {};
  const str = (v, max, what) => { if (typeof v !== 'string') throw new Error(`${what} must be text`); if (v.length > max) throw new Error(`${what} is too long`); return v; };
  const name = (v, what) => { if (typeof v !== 'string' || !/^[\w.-]{1,64}$/.test(v)) throw new Error(`${what} is not a name`); return v; };
  if (raw.line != null) {
    if (typeof raw.line !== 'object') throw new Error('A line is { text, origin }');
    const text = lineOf(str(raw.line.text, 4000, 'The line'));
    if (!text) throw new Error('The line is empty');
    out.line = { text, ...(raw.line.origin ? { origin: name(raw.line.origin, 'The line\'s plugin') } : {}) };
  }
  if (raw.quote != null) {
    const quote = oneLine(str(raw.quote, 4000, 'The quote')).slice(0, QUOTE_MAX).trim();
    if (quote.length < 2) throw new Error('The quote is empty');
    out.quote = quote;
  }
  if (raw.record != null) {
    const r = raw.record;
    if (typeof r !== 'object') throw new Error('A record is { plugin, id, time, text }');
    const rec = {};
    if (r.plugin != null) {
      rec.plugin = name(r.plugin, 'The record\'s plugin');
      if (r.id == null) throw new Error('A plugin\'s record needs its id');
      rec.id = oneLine(str(String(r.id), 600, 'The record\'s id'));
      if (rec.id !== String(r.id)) throw new Error('The record\'s id is not one line');
    } else if (r.kind != null) rec.kind = name(r.kind, 'The record\'s kind');
    rec.time = Number.isFinite(r.time) ? r.time : r.time == null ? null : timeIn(timeOut(str(String(r.time), 40, 'The record\'s time')));
    rec.text = snippet(str(String(r.text ?? ''), 50000, 'The record\'s text'));
    if (rec.time == null && !rec.text) throw new Error('A record needs a time or some text');
    out.record = rec;
  }
  return Object.keys(out).length ? out : null;
}

// ---------------------------------------------------------------------------------------------- the file
function parse(text) {
  const out = [];
  let cur = null, fields = false;
  const finish = (c) => {
    const target = c.target && Object.keys(c.target).length ? c.target : null;
    return { id: commentId(c.at, c.user), at: c.at, user: c.user, title: c.title, path: c.path, page: pageId(c.path), status: c.status,
      text: c.lines.join('\n').trim(), replies: c.replies, on: kindOf(target), target };
  };
  for (const line of text.split('\n')) {
    const m = line.match(HEAD_RE);
    if (m) {
      if (cur) out.push(finish(cur));
      cur = { at: m[1], user: m[2], title: m[3], path: m[4], status: 'open', lines: [], replies: [], target: {} };
      fields = true;
      continue;
    }
    if (!cur) continue;
    if (fields) {
      const f = line.replace(/\r$/, '').match(FIELD_RE);
      if (f && f[1] !== 'Status') {
        if (f[1] === 'Line') cur.target.line = { text: f[3].trim(), ...(f[2] ? { origin: f[2].trim() } : {}) };
        else if (f[1] === 'Quote') cur.target.quote = f[3].trim();
        else cur.target.record = recordIn(f[3].trim());
        continue;
      }
      if (!f) fields = false;
    }
    const st = line.match(/^Status:\s*(\w+)/);
    if (st) { cur.status = st[1].toLowerCase(); continue; }
    const rp = line.match(/^Reply:\s*(.*)$/);
    if (rp) { cur.replies.push(rp[1].trim()); continue; }
    cur.lines.push(line);
  }
  if (cur) out.push(finish(cur));
  return out;
}

// The lines under a new comment's heading that say what it is about
function targetLines(t) {
  const out = [];
  if (!t) return out;
  if (t.line) out.push(`Line${t.line.origin ? ` (${t.line.origin})` : ''}: ${t.line.text}`);
  if (t.record) out.push(`Record: ${recordOut(t.record)}`);
  if (t.quote) out.push(`Quote: ${t.quote}`);
  return out;
}

function read(root) { try { return fs.readFileSync(file(root), 'utf8'); } catch { return ''; } }
function writeAtomic(f, text) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, f);
}

// newest first, as the viewer lists them; page: only that page's ("d/2019-06-09", "m/2019-06", "p/jane-doe", …)
function list(root, { page = null } = {}) {
  const all = parse(read(root)).reverse();
  return page ? all.filter((c) => c.page === page) : all;
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// Appends a comment. page: { id, title, path } (the viewer's page); target: cleanTarget()'s result or null.
function add(root, { user, page, text, target = null }) {
  let existing = read(root);
  // a comment's id is its time and its reader: a second one in the same second takes the next
  const taken = new Set(parse(existing).map((c) => c.id));
  const now = new Date();
  let at = stamp(now);
  for (let i = 1; taken.has(commentId(at, user)); i++) at = stamp(new Date(now.getTime() + i * 1000));
  const title = String(page.title).replace(/[\[\]]/g, '').replace(/\s+/g, ' ');
  const body = String(text).trim().replace(/^(##? |Status:|Reply:)/gm, '\\$1'); // keep bodies from impersonating structure
  const entry = [`## ${at} — ${user} on [${title}](${page.path})`, 'Status: open', ...targetLines(target), '', body, ''].join('\n');
  const old = target && OLD_HEADERS.find((h) => existing.startsWith(h));
  if (old) existing = HEADER + existing.slice(old.length);
  const head = existing.trim() ? existing.replace(/\s*$/, '\n\n') : `${HEADER}\n`;
  writeAtomic(file(root), head + entry);
  return { id: commentId(at, user), at, user, title, path: page.path, page: page.id, status: 'open', text: body, replies: [], on: kindOf(target), target };
}

// Rewrites one comment's Status line in place; optionally adds a Reply line after its text.
function setStatus(root, id, status, reply) {
  if (!['open', 'resolved'].includes(status)) throw new Error('Bad status');
  let text;
  try { text = fs.readFileSync(file(root), 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  const i = lines.findIndex((l) => { const m = l.match(HEAD_RE); return m && commentId(m[1], m[2]) === id; });
  if (i < 0) return null;
  let end = lines.length;
  for (let j = i + 1; j < lines.length; j++) if (HEAD_RE.test(lines[j])) { end = j; break; }
  let statusLine = -1;
  for (let j = i + 1; j < end; j++) if (/^Status:/.test(lines[j])) { statusLine = j; break; }
  if (statusLine >= 0) lines[statusLine] = `Status: ${status}${lines[statusLine].endsWith('\r') ? '\r' : ''}`; else lines.splice(i + 1, 0, `Status: ${status}`), end++;
  if (reply) {
    let last = end - 1;
    while (last > i && !lines[last].trim()) last--;
    lines.splice(last + 1, 0, `Reply: ${oneLine(reply)}`);
  }
  const next = lines.join('\n');
  if (next !== text) writeAtomic(file(root), next);
  return list(root).find((c) => c.id === id) || null;
}

// ---------------------------------------------------------------------------------------------- finding it again
const tokens = (s) => new Set(String(s).toLowerCase().match(/[\p{L}\p{N}']{3,}/gu) || []);

// Which of a day's lines a Line means. lines: [{ text: lineOf(row), origin }] in the day's order.
// -> { index, how: 'text' | 'label' | 'start' } or null when it is no longer there
function resolveLine(line, lines) {
  if (!line || !line.text) return null;
  const want = line.text;
  const exact = lines.findIndex((l) => l.text === want);
  if (exact >= 0) return { index: exact, how: 'text' };
  const label = labelOf(want);
  if (label) {
    const cands = lines.map((l, index) => ({ l, index })).filter((x) => labelOf(x.l.text) === label);
    if (cands.length === 1) return { index: cands[0].index, how: 'label' };
    if (cands.length > 1) {
      // a label that comes more than once that day: the line most like it (its time, the words they share), and
      // between lines equally like it, the one the same plugin generates. (Not the plugin first: a line given a
      // summary stands in the day file and has no plugin any more, while its neighbour still has.)
      const mine = tokens(want), at = (want.match(/^\[\d{1,2}:\d{2}\]/) || [null])[0];
      const scored = cands.map((x) => { let n = at && x.l.text.startsWith(at) ? 3 : 0; for (const w of tokens(x.l.text)) if (mine.has(w)) n++; return { ...x, n }; }).sort((a, b) => b.n - a.n);
      let best = scored.filter((x) => x.n === scored[0].n);
      if (best.length > 1 && line.origin) best = best.filter((x) => x.l.origin === line.origin);
      if (best.length === 1) return { index: best[0].index, how: 'label' };
    }
    return null;
  }
  // a line with no label (a hand-written event): the one line that still starts the same way
  const head = want.slice(0, 60);
  if (head.length < 20) return null;
  const same = lines.map((l, index) => ({ l, index })).filter((x) => !labelOf(x.l.text) && x.l.text.startsWith(head));
  return same.length === 1 ? { index: same[0].index, how: 'start' } : null;
}

// Which of some records a Record means. records: [{ plugin, id, time (UTC ms, a day, or a reader's label), text
// (recordWords()) }]. byContent(plugin): whether that plugin's ids are positions (identity: 'content').
// -> { index, how: 'id' | 'content' } or null when it isn't among them
function resolveRecord(rec, records, byContent = () => true) {
  if (!rec) return null;
  const texts = new Map();
  const textOf = (r) => { if (!texts.has(r)) texts.set(r, snippet(r.text)); return texts.get(r); };
  const time = (r) => rec.time != null && sameTime(r.time, rec.time);
  const words = (r) => Boolean(rec.text) && textOf(r).startsWith(rec.text);
  if (rec.plugin && rec.id != null) {
    const index = records.findIndex((r) => r.plugin === rec.plugin && String(r.id) === String(rec.id));
    if (index >= 0) {
      const r = records[index];
      // an id that is a position holds only while everything known still matches; an export's own id, while
      // either does (a post edited since is still that post)
      const still = byContent(rec.plugin) ? (rec.time == null || time(r)) && (!rec.text || words(r)) : time(r) || words(r) || (rec.time == null && !rec.text);
      if (still) return { index, how: 'id' };
    }
  }
  if (rec.time == null && !rec.text) return null;
  const index = records.findIndex((r) => (!rec.plugin || !r.plugin || r.plugin === rec.plugin) && (rec.time == null || time(r)) && (!rec.text || words(r)));
  return index >= 0 ? { index, how: 'content' } : null;
}

// ---------------------------------------------------------------------------------------------- for readers
// A comment on one line, for a dump: "comment <id> (jane, 2026-11-21) on "the words": the text | reply: …"
// about: what to say it is about when that isn't plain from where the line is printed
function brief(c, about = '') {
  const said = c.text.split('\n').map((l) => l.trim()).filter(Boolean).join(' / ');
  const cut = said.length > 1200 ? `${said.slice(0, 1200)}… (${said.length - 1200} more characters: comments.js --list all --page ${c.page})` : said;
  return `comment ${c.id} (${c.user}, ${c.at.slice(0, 10)}${c.status === 'open' ? '' : `, ${c.status}`})${about ? ` ${about}` : ''}: ${cut}${c.replies.map((r) => ` | reply: ${r}`).join('')}`;
}
// What a comment points at, in a few words: 'on "the words"', 'on the record 2019-06-09T18:02:33.000Z "see you…"'
function aboutText(c, { line = false } = {}) {
  const t = c.target, parts = [];
  if (!t) return '';
  if (line && t.line) parts.push(`on the line "${t.line.text}"`);
  if (t.record) parts.push(`on the record ${[t.record.plugin || t.record.kind, t.record.time == null ? null : timeOut(t.record.time)].filter(Boolean).join(' ')}${t.record.text ? ` "${t.record.text}"` : ''}`);
  if (t.quote) parts.push(`${parts.length ? 'at' : 'on'} "${t.quote}"`);
  return parts.join(', ');
}

module.exports = { COMMENTS_REL, HEADER, OLD_HEADERS, HEAD_RE, parse, list, add, setStatus, cleanTarget, kindOf, lineOf, labelOf, snippet, recordWords, timeOut, resolveLine, resolveRecord, brief, aboutText, oneLine };
