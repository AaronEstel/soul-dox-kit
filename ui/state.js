// Soul Dox viewer — the two things the viewer writes.
//  * Reading state per user: ui/data/reads-<user>.json (gitignored). Which pages each user has
//    opened and the content hash at that time, so changed pages can be flagged.
//  * Comments: <root>/meta/comments.md, plain markdown in the archive so agents can read and
//    resolve them. One "## " heading per comment; see COMMENTS_HEADER for the format.
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToId } = require('./index');

const DATA = path.join(__dirname, 'data');
const COMMENTS_REL = 'meta/comments.md';
const COMMENTS_HEADER = `# Reader comments

Corrections and context left from the web viewer (\`ui/\`). One entry per comment: the heading
gives the time, the reader, and the page it was left on; \`Status:\` is \`open\` or \`resolved\`.

Agents: before working on a page, check here for open comments about it. After applying one,
change its \`Status: open\` to \`Status: resolved\` and add a line starting with \`Reply:\` saying
what changed (and where). Readers can also resolve or reopen comments from the viewer.
`;

const safeUser = (u) => String(u).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'user';
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// ---- reading state ----------------------------------------------------------------------
const readsCache = new Map(); // user -> { pageId: { at, hash } }
const saveTimers = new Map();

function readsFile(user) { return path.join(DATA, `reads-${safeUser(user)}.json`); }

function loadReads(user) {
  if (readsCache.has(user)) return readsCache.get(user);
  let data = {};
  try { data = JSON.parse(fs.readFileSync(readsFile(user), 'utf8')); } catch {}
  readsCache.set(user, data);
  return data;
}

function saveReads(user) {
  clearTimeout(saveTimers.get(user));
  saveTimers.set(user, setTimeout(() => writeAtomic(readsFile(user), JSON.stringify(loadReads(user))), 300));
}

// Snapshots: the page as it was when someone read it, stored once per content hash
// (ui/data/snap/<hash>.md, shared by all users), so "what changed since I read this" can be shown.
const SNAP = path.join(DATA, 'snap');
function saveSnapshot(hash, md) {
  if (!hash || typeof md !== 'string') return;
  const f = path.join(SNAP, `${hash}.md`);
  if (!fs.existsSync(f)) writeAtomic(f, md);
}
function snapshot(hash) {
  try { return fs.readFileSync(path.join(SNAP, `${String(hash).replace(/[^0-9a-f]/g, '')}.md`), 'utf8'); } catch { return null; }
}

function markRead(user, page) {
  const reads = loadReads(user);
  reads[page.id] = { at: new Date().toISOString(), hash: page.hash };
  saveReads(user);
  saveSnapshot(page.hash, page.md);
  return reads[page.id];
}

function markAllRead(user, pages) {
  const reads = loadReads(user);
  const at = new Date().toISOString();
  for (const p of pages) { reads[p.id] = { at, hash: p.hash }; saveSnapshot(p.hash, p.md); }
  saveReads(user);
  return pages.length;
}

// ---- comments -----------------------------------------------------------------------------
const HEAD_RE = /^## (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) — (.+?) on \[([^\]]*)\]\(([^)]+)\)\s*$/;

function commentsFile(root) { return path.join(root, COMMENTS_REL); }
function commentId(at, user) { return `${at.replace(/\D/g, '')}-${safeUser(user)}`; }

function parseComments(text) {
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = line.match(HEAD_RE);
    if (m) {
      if (cur) out.push(finish(cur));
      cur = { at: m[1], user: m[2], title: m[3], path: m[4], page: pathToId(m[4]), status: 'open', lines: [], replies: [] };
      continue;
    }
    if (!cur) continue;
    const st = line.match(/^Status:\s*(\w+)/);
    if (st) { cur.status = st[1].toLowerCase(); continue; }
    const rp = line.match(/^Reply:\s*(.*)$/);
    if (rp) { cur.replies.push(rp[1].trim()); continue; }
    cur.lines.push(line);
  }
  if (cur) out.push(finish(cur));
  return out;
  function finish(c) { return { id: commentId(c.at, c.user), at: c.at, user: c.user, title: c.title, path: c.path, page: c.page, status: c.status, text: c.lines.join('\n').trim(), replies: c.replies }; }
}

function listComments(root, { page = null } = {}) {
  let text = '';
  try { text = fs.readFileSync(commentsFile(root), 'utf8'); } catch {}
  const all = parseComments(text).reverse(); // newest first
  return page ? all.filter((c) => c.page === page) : all;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function addComment(root, { user, pageInfo: page, text }) {
  const file = commentsFile(root);
  let existing = '';
  try { existing = fs.readFileSync(file, 'utf8'); } catch {}
  const at = stamp();
  const title = String(page.title).replace(/[\[\]]/g, '');
  const body = String(text).trim().replace(/^(##? |Status:|Reply:)/gm, '\\$1'); // keep bodies from impersonating structure
  const entry = `## ${at} — ${user} on [${title}](${page.path})\nStatus: open\n\n${body}\n`;
  const head = existing.trim() ? existing.replace(/\s*$/, '\n\n') : COMMENTS_HEADER + '\n';
  writeAtomic(file, head + entry);
  return { id: commentId(at, user), at, user, title, path: page.path, page: page.id, status: 'open', text: body, replies: [] };
}

// Rewrites one comment's Status line in place; optionally appends a Reply line.
function setCommentStatus(root, id, status, reply) {
  if (!['open', 'resolved'].includes(status)) throw new Error('Bad status');
  const file = commentsFile(root);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  let i = lines.findIndex((l) => { const m = l.match(HEAD_RE); return m && commentId(m[1], m[2]) === id; });
  if (i < 0) return null;
  let end = lines.length;
  for (let j = i + 1; j < lines.length; j++) if (HEAD_RE.test(lines[j])) { end = j; break; }
  let statusLine = -1;
  for (let j = i + 1; j < end; j++) if (/^Status:/.test(lines[j])) { statusLine = j; break; }
  if (statusLine >= 0) lines[statusLine] = `Status: ${status}`; else lines.splice(i + 1, 0, `Status: ${status}`), end++;
  if (reply) {
    let last = end - 1;
    while (last > i && !lines[last].trim()) last--;
    lines.splice(last + 1, 0, `Reply: ${String(reply).trim().replace(/\n+/g, ' ')}`);
  }
  writeAtomic(file, lines.join('\n'));
  return listComments(root).find((c) => c.id === id) || null;
}

// ---- activity log -----------------------------------------------------------------------
// What's done in the viewer is itself part of the record (an evening spent rereading a year, a correction, a
// search), so each action is a line in <raw>/viewer/activity.jsonl, which sources/viewer.js turns into day lines:
//   { at (ISO, UTC), user, kind: 'read' | 'search' | 'comment' | 'answer' | 'untag' | 'tag' | 'upkeep', … }
// It sits with the exports, so it's never committed. A failure to write it never fails the request.
const activityFile = (raw) => path.join(raw, 'viewer', 'activity.jsonl');
const lastSearch = new Map();   // user -> the query just logged, so paging through results isn't logged again
function logActivity(raw, user, entry) {
  try {
    if (entry.kind === 'search') {
      const q = String(entry.q || '').trim();
      if (q.length < 2 || lastSearch.get(user) === q) return;
      lastSearch.set(user, q);
      entry = { ...entry, q: q.slice(0, 200) };
    }
    fs.mkdirSync(path.dirname(activityFile(raw)), { recursive: true });
    fs.appendFileSync(activityFile(raw), `${JSON.stringify({ at: new Date().toISOString(), user: user || 'me', ...entry })}\n`);
  } catch { /* the log is a nicety */ }
}

// The first time, the log starts with what was already known: each page's latest read, the comments in
// meta/comments.md and the answers in meta/questions.md (their times are this computer's local time).
function backfillActivity(raw, root) {
  if (fs.existsSync(activityFile(raw)) || !fs.existsSync(raw)) return 0;
  const rows = [];
  try {
    for (const f of fs.readdirSync(DATA)) {
      const m = f.match(/^reads-(.+)\.json$/);
      if (!m) continue;
      for (const [page, r] of Object.entries(JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')))) if (r && r.at) rows.push({ at: r.at, user: m[1], kind: 'read', page });
    }
  } catch { /* no reading state */ }
  const local = (s) => { const d = new Date(s.replace(' ', 'T')); return isNaN(d) ? null : d.toISOString(); };
  for (const c of listComments(root)) { const at = local(c.at || ''); if (at) rows.push({ at, user: c.user, kind: 'comment', page: c.page, text: String(c.text || '').slice(0, 300) }); }
  try {
    const text = fs.readFileSync(path.join(root, 'meta', 'questions.md'), 'utf8');
    for (const block of text.split(/^## /m).slice(1)) {
      const page = (block.match(/\]\(([^)]+)\)/) || [])[1];
      for (const a of block.matchAll(/^Answer \(([^,]+), (\d{4}-\d{2}-\d{2} \d{2}:\d{2})\):/gm)) { const at = local(a[2]); if (at) rows.push({ at, user: a[1], kind: 'answer', page: page ? pathToId(page) || page : null }); }
    }
  } catch { /* no questions */ }
  if (!rows.length) return 0;
  rows.sort((a, b) => (a.at < b.at ? -1 : 1));
  fs.mkdirSync(path.dirname(activityFile(raw)), { recursive: true });
  fs.writeFileSync(activityFile(raw), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return rows.length;
}

module.exports = { loadReads, markRead, markAllRead, snapshot, listComments, addComment, setCommentStatus, logActivity, backfillActivity, COMMENTS_REL };
