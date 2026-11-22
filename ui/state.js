// Soul Dox viewer — the two things the viewer writes.
//  * Reading state per user: ui/data/reads-<user>.json (gitignored). Which pages each user has
//    opened and the content hash at that time, so changed pages can be flagged.
//  * Comments: <root>/meta/comments.md, plain markdown in the archive so agents can read and
//    resolve them. One "## " heading per comment; scripts/lib/comments.js has the format.
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToId } = require('./index');
const comments = require('../scripts/lib/comments');

const DATA = path.join(__dirname, 'data');
const { COMMENTS_REL } = comments;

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
// The file, its syntax and how a comment's line or record is found again live in scripts/lib/comments.js, which
// the kit's scripts read too (source-dump.js prints comments beside what they are about; comments.js resolves).
const listComments = (root, opts) => comments.list(root, opts);

// pageInfo: the viewer's page ({ id, title, path }); target: comments.cleanTarget()'s result, or nothing for a
// comment about the whole page
function addComment(root, { user, pageInfo: page, text, target = null }) {
  return comments.add(root, { user, page, text, target });
}

// Rewrites one comment's Status line in place; optionally appends a Reply line.
const setCommentStatus = (root, id, status, reply) => comments.setStatus(root, id, status, reply);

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
