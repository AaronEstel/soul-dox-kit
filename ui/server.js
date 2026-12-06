// Soul Dox viewer — HTTP server.
// Serves the single-page app in public/ and a JSON API over the archive. The archive itself is
// read-only here; the only writes are per-user reading state (ui/data/), reader comments
// (meta/comments.md) and answers to agents' questions (meta/questions.md). No dependencies. Listens on every interface so phones on the LAN and the
// tailnet can reach it; only answers to local, private-network and Tailscale hostnames.
//
// Users: SOULDOX_USERS="alex:passcode1,sam:passcode2" (env or the data repo's .env). With users set,
// everything is behind a login and reading state and comments are per user. SOULDOX_PASSCODE
// alone still works and defines a single user called "me". With neither, the app is open.
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
require('../scripts/lib/plugins').withPluginFlags();   // plugins that read SQLite need node's flag for it
const { createStore, diffLines, pathToId, isData } = require('./index');
const questions = require('../scripts/lib/questions');
const comments = require('../scripts/lib/comments');
const upkeep = require('../scripts/lib/upkeep');
const state = require('./state');
const { createSources } = require('./sources');
const { createMeaning } = require('./meaning');
const { DATA, RAW } = require('../scripts/lib/paths');   // RAW: _raw/ (a worktree shares the main checkout's), or SOULDOX_RAW
const config = require('../scripts/lib/config');

// The archive served is the data repo the kit's scripts work on: the folder with soul-dox.config.js at or above
// the current one, else SOULDOX_DATA. Days are read from the store, which belongs to that archive, so
// SOULDOX_ROOT can no longer point the viewer at another checkout: its days would come from the wrong place.
const ROOT = DATA;
if (process.env.SOULDOX_ROOT && !isData(process.env.SOULDOX_ROOT)) {
  console.error(`SOULDOX_ROOT is ${path.resolve(process.env.SOULDOX_ROOT)}, but the archive found is ${DATA}. `
    + 'The viewer serves the archive it is started from: to view another checkout or worktree, start the server from inside that folder, '
    + 'or from anywhere else with SOULDOX_DATA set to it, and leave SOULDOX_ROOT unset.');
  process.exit(1);
}
loadDotEnv(path.join(ROOT, '.env'));
const PORT = Number(process.env.SOULDOX_PORT) || 7778;
// '::' answers on both IPv6 and IPv4 ("localhost" resolves to ::1 first in browsers and curl,
// and a v4-only bind costs a 200 ms timeout per request). Falls back to v4 if v6 is off.
const BIND = process.env.SOULDOX_BIND || '::';
const OPEN_USER = 'me'; // the implicit user when no passcodes are configured, and the one SOULDOX_PASSCODE defines
const USERS = parseUsers();
const LOCKED = USERS.size > 0;
const EXTRA_HOSTS = (process.env.SOULDOX_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
const PUBLIC = path.join(__dirname, 'public');
const COOKIE = 'souldox';
const COOKIE_DAYS = 30;

const log = (msg) => console.log(`${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${msg}`);

// KEY=VALUE lines; only fills variables that aren't already set in the environment.
function loadDotEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

function parseUsers() {
  const users = new Map();
  for (const part of (process.env.SOULDOX_USERS || '').split(',')) {
    const i = part.indexOf(':');
    if (i <= 0) continue;
    const name = part.slice(0, i).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const pass = part.slice(i + 1).trim();
    if (name && pass) users.set(name, pass);
  }
  if (!users.size && process.env.SOULDOX_PASSCODE) users.set(OPEN_USER, process.env.SOULDOX_PASSCODE);
  return users;
}

// ---- host allowlist: localhost, private LAN ranges, Tailscale, this machine's name ----
const HOSTNAME = os.hostname().toLowerCase();
function hostAllowed(host = '') {
  const h = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!h) return false;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === HOSTNAME || EXTRA_HOSTS.includes(h)) return true;
  if (h.endsWith('.ts.net') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home')) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(h) || /^192\.168\.\d+\.\d+$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(h)) return true; // Tailscale CGNAT range
  return h === HOSTNAME.split('.')[0];
}

// ---- sessions: one HttpOnly cookie "user.hmac", the HMAC keyed by that user's passcode ----
const loginAttempts = new Map(); // ip -> { n, at }

function tokenFor(user) { return `${user}.${crypto.createHmac('sha256', USERS.get(user)).update(`souldox-session-v1:${user}`).digest('hex')}`; }
function cookieValue(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? m[1] : null;
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// The signed-in user name, or null when locked and not signed in.
function currentUser(req) {
  if (!LOCKED) return OPEN_USER;
  const c = cookieValue(req);
  if (!c) return null;
  const user = c.slice(0, c.indexOf('.'));
  return USERS.has(user) && safeEqual(c, tokenFor(user)) ? user : null;
}
function tooManyAttempts(ip) {
  const now = Date.now();
  if (loginAttempts.size > 500) for (const [k, v] of loginAttempts) if (now - v.at > 60_000) loginAttempts.delete(k);
  const e = loginAttempts.get(ip) || { n: 0, at: now };
  if (now - e.at > 60_000) { e.n = 0; e.at = now; }
  e.n++;
  loginAttempts.set(ip, e);
  return e.n > 10;
}

// ---- http helpers ----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
  '.md': 'text/markdown; charset=utf-8' };

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(body));
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return reject(httpError(415, 'Expected JSON'));
    let data = '', over = false;
    req.on('data', (c) => { if (over) return; data += c; if (data.length > 2e5) { over = true; data = ''; reject(httpError(413, 'Request too large')); } });
    req.on('end', () => { if (over) return; try { resolve(JSON.parse(data || '{}')); } catch { reject(httpError(400, 'Bad JSON')); } });
    req.on('error', () => reject(httpError(400, 'Request failed')));
  });
}

const store = createStore(ROOT, { log });
const sources = createSources(RAW, { dataDir: path.join(__dirname, 'data'), log, aliases: () => store.state.aliases });
const meaning = createMeaning({ log, hasDay: (day) => store.hasDay(day) });

// What links pointed to (links/, from scripts/fetch-links.js), reloaded when its files change
const { loadStore: loadLinks, normalize: normalizeLink } = require('../scripts/lib/links');
let linkCache = { at: 0, sig: null, map: new Map() };
function linkStore() {
  if (Date.now() - linkCache.at < 10000) return linkCache.map;
  const dir = path.join(ROOT, 'links');
  const sig = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}`).join('|') : '';
  if (sig !== linkCache.sig) linkCache.map = loadLinks(ROOT);
  linkCache = { at: Date.now(), sig, map: linkCache.map };
  return linkCache.map;
}

async function api(req, res, url) {
  const p = url.pathname;
  const q = url.searchParams;
  if (req.method === 'POST' && p === '/api/login') {
    if (!LOCKED) return send(res, 200, { ok: true, locked: false });
    if (tooManyAttempts(req.socket.remoteAddress)) throw httpError(429, 'Too many attempts; wait a minute');
    const body = await readJson(req);
    const user = String(body.user || (USERS.size === 1 ? [...USERS.keys()][0] : '')).toLowerCase();
    const pass = USERS.get(user);
    if (!pass || typeof body.passcode !== 'string' || !safeEqual(body.passcode, pass)) throw httpError(401, 'Wrong name or passcode');
    const cookie = `${COOKIE}=${tokenFor(user)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_DAYS * 86400}`;
    return send(res, 200, { ok: true, user }, { 'Set-Cookie': cookie });
  }
  if (req.method === 'POST' && p === '/api/logout') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
  }
  const user = currentUser(req);
  if (p === '/api/me') return send(res, 200, { locked: LOCKED, unlocked: Boolean(user), user, users: LOCKED ? [...USERS.keys()] : [], host: HOSTNAME, photos: Boolean(user && IMMICH().url && IMMICH().key), deviantart: Boolean(user && config.photos.deviantart) });
  if (!user) throw httpError(401, 'locked');
  const reads = state.loadReads(user);

  if (req.method === 'POST') {
    let m0;
    if ((m0 = p.match(/^\/api\/review\/([\w.-]+)\/pick$/))) {
      const { item, choice = null, note = '' } = await readJson(req);
      return send(res, 200, savePick(m0[1], user, String(item), choice, String(note).slice(0, 2000)));
    }
    if (p === '/api/photos/addtag') {
      const { tag, ids } = await readJson(req);
      if (typeof tag !== 'string' || !tag.trim() || !Array.isArray(ids) || ids.length > 2000) throw httpError(400, 'Give a tag and up to 2000 photo ids');
      state.logActivity(RAW, user, { kind: 'tag', tag: tag.trim(), n: ids.length });
      return send(res, 200, await addTag(tag.trim(), ids.map(String)));
    }
    if (p === '/api/photos/untag') {
      const { tag, ids } = await readJson(req);
      if (typeof tag !== 'string' || !Array.isArray(ids) || ids.length > 2000) throw httpError(400, 'Give a tag and up to 2000 photo ids');
      state.logActivity(RAW, user, { kind: 'untag', tag, n: ids.length });
      return send(res, 200, await untag(tag, ids.map(String), user));
    }
    if (p === '/api/reindex') { const S = store.reindex(); return send(res, 200, { ok: true, days: S.dates.length, buildMs: S.buildMs }); }
    if (p === '/api/read') {
      const { id } = await readJson(req);
      const page = typeof id === 'string' ? store.page(id) : null;
      if (!page) throw httpError(404, 'No such page');
      state.logActivity(RAW, user, { kind: 'read', page: id });
      return send(res, 200, { ok: true, id, read: state.markRead(user, page) });
    }
    if (p === '/api/read-all') return send(res, 200, { ok: true, marked: state.markAllRead(user, store.pages()) });
    if (p === '/api/links') {
      const { urls } = await readJson(req);
      const map = linkStore(), out = {};
      for (const u of Array.isArray(urls) ? urls.slice(0, 500) : []) {
        const e = typeof u === 'string' && map.get(normalizeLink(u));
        if (e && (e.title || e.description)) out[u] = { url: e.url, title: e.title, site: e.site, description: e.description, published: e.published, status: e.status, via: e.via, excerpt: e.excerpt ? e.excerpt.slice(0, 600) : null };
      }
      return send(res, 200, out);
    }
    if (p === '/api/comments') {
      // target (optional): what on the page the comment is about. { line: { text, origin } } a day's line;
      // { line, record: { plugin, id, time, text } } a raw record behind that line; { quote } the words
      // selected, with { line } when they are part of a day's line. Without it, the whole page, as ever.
      const { page: id, text, target: asked } = await readJson(req);
      const page = typeof id === 'string' ? store.page(id) : null;
      if (!page) throw httpError(404, 'No such page');
      if (typeof text !== 'string' || !text.trim()) throw httpError(400, 'Empty comment');
      if (text.length > 20000) throw httpError(413, 'Comment too long');
      let target;
      try { target = comments.cleanTarget(asked); } catch (e) { throw httpError(400, e.message); }
      if (target && target.line && page.kind !== 'day') throw httpError(400, 'Only a day has lines');
      if (target && target.record && !target.line) throw httpError(400, 'A record is commented on from the line it sits behind');
      const on = comments.kindOf(target);
      state.logActivity(RAW, user, { kind: 'comment', page: id, text: text.trim().slice(0, 300), ...(on === 'page' ? {} : { on }) });
      return send(res, 200, { ok: true, comment: state.addComment(ROOT, { user, pageInfo: page, text, target }) });
    }
    if (p === '/api/questions/answer') {
      const { id, answer } = await readJson(req);
      if (typeof answer !== 'string' || !answer.trim()) throw httpError(400, 'Empty answer');
      if (answer.length > 20000) throw httpError(413, 'Answer too long');
      const q = questions.answer(ROOT, String(id), user, answer);
      if (!q) throw httpError(404, 'No such question');
      state.logActivity(RAW, user, { kind: 'answer', page: withPage(q).page || null });
      return send(res, 200, { ok: true, question: withPage(q) });
    }
    if (p === '/api/questions/status') {
      const { id, status } = await readJson(req);
      if (!['open', 'dropped'].includes(status)) throw httpError(400, 'Readers can reopen or drop a question');
      const q = questions.setStatus(ROOT, String(id), status, status === 'dropped' ? 'dropped from the viewer' : null, user);
      if (!q) throw httpError(404, 'No such question');
      return send(res, 200, { ok: true, question: withPage(q) });
    }
    if (p === '/api/upkeep') {
      const { id, action, days, note } = await readJson(req);
      try { upkeep.act(String(id), String(action), { days, note }); } catch (e) { throw httpError(400, e.message); }
      if (['requested', 'arrived', 'off'].includes(action)) state.logActivity(RAW, user, { kind: 'upkeep', id: String(id), action });
      return send(res, 200, upkeepPage());
    }
    if (p === '/api/upkeep/task') {
      const { action, ...rest } = await readJson(req);
      try { upkeep.task(String(action), rest); } catch (e) { throw httpError(400, e.message); }
      return send(res, 200, upkeepPage());
    }
    if (p === '/api/comments/status') {
      // status as it is, with a reply: a reader's reply alone
      const { id, status, reply } = await readJson(req);
      if (!['open', 'resolved'].includes(status)) throw httpError(400, 'A comment is open or resolved');
      if (reply != null && (typeof reply !== 'string' || reply.length > 5000)) throw httpError(400, 'A reply is up to 5,000 characters of text');
      const c = state.setCommentStatus(ROOT, String(id), String(status), reply && reply.trim() ? `${reply.trim()} (${user})` : null);
      if (!c) throw httpError(404, 'No such comment');
      return send(res, 200, { ok: true, comment: c });
    }
    throw httpError(404, 'Not found');
  }
  if (req.method !== 'GET') throw httpError(405, 'Method not allowed');
  let m;
  if (p === '/api/overview') return send(res, 200, store.overview(reads));
  if ((m = p.match(/^\/api\/year\/(\d{4})$/))) return found(res, store.year(m[1], reads));
  if ((m = p.match(/^\/api\/month\/(\d{4}-\d{2})$/))) return found(res, store.month(m[1], reads));
  if ((m = p.match(/^\/api\/day\/(\d{4}-\d{2}-\d{2})$/))) return found(res, store.day(m[1], reads));
  // what was around a day that no source wrote down: weather, holidays, sky, news, the wake window (lib/context.js)
  if ((m = p.match(/^\/api\/context\/(\d{4}-\d{2}-\d{2})$/))) {
    const X = require('../scripts/lib/context');
    const c = X.dayContext(m[1]);
    return send(res, 200, { ...c, astrology: X.astrology(c.sky) });
  }
  if (p === '/api/people') return send(res, 200, store.people(reads));
  if ((m = p.match(/^\/api\/person\/([a-z0-9-]+)$/))) {
    const offset = Math.max(0, Number(q.get('offset')) || 0);
    const limit = Math.min(1000, Math.max(1, Number(q.get('limit')) || 200));
    return found(res, store.person(m[1], { offset, limit, reads }));
  }
  if (p === '/api/orbit') return send(res, 200, orbitData());
  if ((m = p.match(/^\/api\/photos\/day\/(\d{4}-\d{2}-\d{2})$/))) return send(res, 200, await photosOfDay(m[1]));
  if ((m = p.match(/^\/api\/photos\/thumb\/([0-9a-f-]{36})$/))) return proxyThumb(res, m[1], q.get('size') === 'preview' ? 'preview' : 'thumbnail');
  if ((m = p.match(/^\/api\/photos\/asset\/([0-9a-f-]{36})$/))) return send(res, 200, await assetDetails({ id: m[1] }));
  if (p === '/api/photos/tags') return send(res, 200, await tagIndex());
  if (p === '/api/photos/tag') return send(res, 200, await tagAssets(q.get('value') || '', Math.max(1, Number(q.get('page')) || 1)));
  if (p === '/api/reviews') return send(res, 200, listReviews());
  if ((m = p.match(/^\/api\/review\/([\w.-]+)$/))) return found(res, reviewData(m[1], user));
  if ((m = p.match(/^\/api\/review\/([\w.-]+)\/file\/([\w.-]+\.(?:jpe?g|png|webp|gif))$/i))) return serveReviewFile(res, m[1], m[2]);
  if (p === '/api/sources') return send(res, 200, store.familiesByMonth());
  if (p === '/api/status') return send(res, 200, store.status());
  if (p === '/api/docs') return send(res, 200, store.docs());
  if (p === '/api/genetics') return send(res, 200, geneticsQuery(q));
  if (p === '/api/doc') {
    const d = store.doc(q.get('path') || '');
    if (!d) throw httpError(404, 'Not found');
    const page = store.page(`doc/${d.path}`);
    const r = reads[page.id];
    return send(res, 200, { ...d, read: !r ? 'unread' : r.hash !== page.hash ? 'changed' : 'read', readAt: r ? r.at : null });
  }
  if (p === '/api/new') return send(res, 200, store.whatsNew(reads, { limit: Math.min(2000, Number(q.get('limit')) || 400) }));
  if (p === '/api/next-unread') return send(res, 200, { next: store.nextUnread(reads, q.get('from') || '') });
  if (p === '/api/diff') {
    const id = q.get('id') || '';
    const page = store.page(id);
    if (!page) throw httpError(404, 'No such page');
    const r = reads[id];
    if (!r) return send(res, 200, { id, available: false, reason: "You haven't read this page yet, so there is nothing to compare with." });
    let old = state.snapshot(r.hash), via = 'snapshot';
    if (old === null) { old = gitVersionBefore(page.path, r.at); via = 'git'; }
    if (old === null) return send(res, 200, { id, available: false, readAt: r.at, reason: 'No copy of the page as it was when you read it (reads before snapshots began, and no commit from then).' });
    const hunks = diffLines(old, page.md);
    const added = hunks.filter((h) => h.t === '+').length, removed = hunks.filter((h) => h.t === '-').length;
    return send(res, 200, { id, title: page.title, available: true, readAt: r.at, via, same: old === page.md, added, removed, hunks });
  }
  if (p === '/api/source') {
    const date = q.get('date') || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw httpError(400, 'Bad date');
    const found = sources.lookup({ src: q.get('src') || '', date, label: q.get('label') || '', id: q.get('id') || null });
    // c: the ids of comments on records behind this line; each comes back with the record it is about now
    const ids = (q.get('c') || '').split(',').filter(Boolean).slice(0, 200);
    if (ids.length && Array.isArray(found.records)) found.comments = recordComments(ids, found.records);
    return send(res, 200, found);
  }
  if (p === '/api/source/mail') {
    const m = sources.mail({ src: q.get('src') || '', offset: Number(q.get('offset')), length: Number(q.get('length')) });
    if (!m) throw httpError(404, 'Not found');
    return send(res, 200, m);
  }
  if (p === '/api/source/status') return send(res, 200, { raw: RAW, exists: fs.existsSync(RAW), mbox: sources.status() });
  if (p === '/api/comments') {
    const page = q.get('page') || null;
    return send(res, 200, { comments: placed(state.listComments(ROOT, { page }), page), file: state.COMMENTS_REL });
  }
  if (p === '/api/upkeep') return send(res, 200, upkeepPage());
  if (p === '/api/questions') {
    const page = q.get('page') || null;
    const all = questions.load(ROOT).map(withPage).filter((x) => !page || x.page === page);
    const counts = Object.fromEntries(questions.STATUSES.map((s) => [s, all.filter((x) => x.status === s).length]));
    return send(res, 200, { questions: all, counts, file: questions.QUESTIONS_REL, web: immichWeb() });
  }
  if (p === '/api/search') {
    const kinds = (q.get('in') || '').split(',').filter(Boolean);
    const limit = Math.min(500, Math.max(1, Number(q.get('limit')) || 100));
    const offset = Math.max(0, Number(q.get('offset')) || 0);
    state.logActivity(RAW, user, { kind: 'search', q: q.get('q') || '' });
    return send(res, 200, store.search(q.get('q') || '', { kinds, limit, offset, from: q.get('from') || null, to: q.get('to') || null }));
  }
  if (p === '/api/meaning') {
    const kinds = (q.get('in') || '').split(',').filter(Boolean);
    const limit = Math.min(60, Math.max(1, Number(q.get('limit')) || 30));
    const date = (v) => (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(v || '') ? v : null);
    state.logActivity(RAW, user, { kind: 'search', q: q.get('q') || '', by: 'meaning' });
    return send(res, 200, await meaning.search((q.get('q') || '').slice(0, 500), { kinds, limit, from: date(q.get('from')), to: date(q.get('to')) }));
  }
  throw httpError(404, 'Not found');
}
// Photos: what Immich has from a day (IMMICH_URL and IMMICH_API_KEY from the data repo's .env; IMMICH_WEB_URL, if
// set, is the address for "open in Immich" links). Each asset is a photo (the owner's photos and conversation media),
// AI (tagged AI or generated, or in the outputs library), or library (other external-library folders, such as saved
// art). Captions come from the "souldox" metadata the enrich pipeline writes.
const IMMICH = () => ({ url: (process.env.IMMICH_URL || '').replace(/\/$/, ''), key: process.env.IMMICH_API_KEY || '' });
const photoCache = new Map();   // date -> { at, data }
async function immich(pathname, opts = {}) {
  const { url, key } = IMMICH();
  const r = await fetch(url + pathname, { ...opts, headers: { 'x-api-key': key, 'Content-Type': 'application/json', Accept: 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) throw httpError(r.status === 404 ? 404 : 502, `Immich ${pathname} → ${r.status}`);
  return r;
}
async function photosOfDay(date) {
  const { url, key } = IMMICH();
  if (!url || !key) return { configured: false, items: [] };
  const hit = photoCache.get(date);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  // a window wider than the day in any time zone, then the asset's own local date decides
  const d = new Date(`${date}T12:00:00Z`);
  const takenAfter = new Date(d.getTime() - 36 * 3600e3).toISOString(), takenBefore = new Date(d.getTime() + 36 * 3600e3).toISOString();
  const found = [];
  for (let page = 1; page && page < 10; ) {
    const j = await (await immich('/api/search/metadata', { method: 'POST', body: JSON.stringify({ takenAfter, takenBefore, page, size: 1000, withExif: true }) })).json();
    found.push(...j.assets.items.filter((a) => (a.localDateTime || '').slice(0, 10) === date && !a.isTrashed && a.visibility !== 'hidden'));
    page = j.assets.nextPage ? Number(j.assets.nextPage) : 0;
  }
  const items = [];
  for (let i = 0; i < found.length; i += 12) items.push(...await Promise.all(found.slice(i, i + 12).map((a) => assetDetails(a))));
  items.sort((x, y) => x.time.localeCompare(y.time));
  const data = { configured: true, web: immichWeb(), items };
  photoCache.set(date, { at: Date.now(), data });
  return data;
}
// Everything waiting on someone: exports due for a fresh copy and the owner's reminders (scripts/lib/upkeep.js),
// questions and comments still open, and summaries an agent has yet to write or revise.
function upkeepPage() {
  const st = upkeep.status({ through: store.sourceThrough() });
  const qs = questions.load(ROOT);
  const months = store.status().flatMap((y) => y.months);
  const years = store.status();
  const mine = {
    due: st.exports.filter((x) => x.status === 'due' && x.by !== 'script').length + st.tasks.filter((t) => t.status === 'due').length,
    failed: st.exports.filter((x) => x.status === 'failed' || x.status === 'blocked').length,
    questions: qs.filter((x) => x.status === 'open').length,
  };
  return {
    ...st,
    // what the badge in the menu counts: things only the owner can do
    count: mine.due + mine.failed + mine.questions,
    mine,
    questions: { open: mine.questions, answered: qs.filter((x) => x.status === 'answered').length },
    comments: { open: state.listComments(ROOT).filter((c) => c.status === 'open').length },
    rollups: { stale: months.filter((m) => m.state === 'stale').length, todo: months.filter((m) => m.state === 'todo').length, years: years.filter((y) => y.state === 'stale' || y.state === 'ready').length },
  };
}

const immichWeb = () => (process.env.IMMICH_WEB_URL || IMMICH().url).replace(/\/$/, '');
const AI_TAG = /^(AI|generated-image|generated-video|dalle|Gemini\/generated)$/;
function assetKind(a, tags) {
  const p = a.originalPath || '';
  // external libraries are told by where they're mounted (config.photos.aiPaths, libraryPaths)
  const under = (list) => (list || []).some((prefix) => p.startsWith(prefix));
  return tags.some((t) => AI_TAG.test(t)) || under(config.photos.aiPaths) ? 'ai' : under(config.photos.libraryPaths) ? 'library' : 'photo';
}
const brief = (a) => ({ id: a.id, type: a.type, date: (a.localDateTime || '').slice(0, 10), time: (a.localDateTime || '').slice(11, 16), name: a.originalFileName,
  duration: a.type === 'VIDEO' && a.duration ? clock(a.duration) : null });
async function souldoxRecord(id) {
  const meta = await (await immich(`/api/assets/${id}/metadata`)).json().catch(() => []);
  return (Array.isArray(meta) ? meta.find((x) => x.key === 'souldox') : null)?.value || null;
}
// Everything the lightbox shows about one asset. `a` may be a search result or just { id }.
async function assetDetails(a) {
  let full = a, rec = null;
  try { full = await (await immich(`/api/assets/${a.id}`)).json(); } catch {}
  try { rec = await souldoxRecord(a.id); } catch {}
  rec = rec || {};
  const tags = (full.tags || []).map((t) => t.value);
  return {
    ...brief(full), kind: assetKind(full, tags),
    people: (full.people || []).map((p) => p.name).filter(Boolean),
    description: ((full.exifInfo || a.exifInfo || {}).description || '').trim(),
    caption: rec.caption || '', rating: rec.rating || null,
    tags: tags.filter((t) => !/^(From|Source)\//.test(t)).sort((x, y) => /\//.test(x) - /\//.test(y) || x.localeCompare(y)),
    captionTags: rec.tags || [],
    characters: rec.characters || [], prompt: rec.prompt || '',
    from: tags.filter((t) => t.startsWith('From/')).map((t) => t.slice(5)),
    source: tags.filter((t) => t.startsWith('Source/')).map((t) => t.slice(7)),
  };
}

// Tag pages: browse what carries an Immich tag and take it off the photos it doesn't fit. A removal is also written
// into each asset's "souldox" record (as "removed", and out of "booru"/"characters"), so immich_enrich.py never puts
// the tag back, and appended to <index>/tag-removals.jsonl.
let tagList = null;   // { at, tags: [{ id, value }] }
async function immichTags() {
  if (tagList && Date.now() - tagList.at < 5 * 60 * 1000) return tagList.tags;
  const all = await (await immich('/api/tags')).json();
  tagList = { at: Date.now(), tags: all.filter((t) => t.value && t.value.trim()).map((t) => ({ id: t.id, value: t.value })) };
  return tagList.tags;
}
const TAG_COUNTS = () => path.join(require('../scripts/lib/paths').INDEX, 'immich-tag-counts.json');
let tagCounts = null, counting = null;
function loadTagCounts() {
  if (!tagCounts) try { tagCounts = JSON.parse(fs.readFileSync(TAG_COUNTS(), 'utf8')); } catch { tagCounts = { at: 0, counts: {} }; }
  if (!counting && Date.now() - tagCounts.at > 12 * 3600e3) counting = countTags().catch((e) => log(`tag counts: ${e.message}`)).finally(() => { counting = null; });
  return tagCounts;
}
// One statistics call per tag (~40 ms each), six at a time; a couple of minutes for ~10k tags.
async function countTags() {
  const tags = await immichTags(), counts = {};
  for (let i = 0; i < tags.length; i += 6) {
    await Promise.all(tags.slice(i, i + 6).map(async (t) => {
      try { counts[t.value] = (await (await immich('/api/search/statistics', { method: 'POST', body: JSON.stringify({ tagIds: [t.id] }) })).json()).total; } catch {}
    }));
  }
  tagCounts = { at: Date.now(), counts };
  fs.writeFileSync(TAG_COUNTS(), JSON.stringify(tagCounts));
  log(`counted ${tags.length} Immich tags`);
}
async function tagIndex() {
  if (!IMMICH().url || !IMMICH().key) return { configured: false, tags: [] };
  const tags = await immichTags(), { counts, at } = loadTagCounts();
  return { configured: true, counting: Boolean(counting), countedAt: at || null, tags: tags.map((t) => ({ value: t.value, n: counts[t.value] ?? null })) };
}
// a tag made in Immich since the list was fetched: fetch it again before giving up
async function findTag(value) {
  let tag = (await immichTags()).find((t) => t.value === value);
  if (!tag) { tagList = null; tag = (await immichTags()).find((t) => t.value === value); }
  return tag;
}
async function tagAssets(value, page) {
  const tag = await findTag(value);
  if (!tag) throw httpError(404, 'No such tag');
  const j = await (await immich('/api/search/metadata', { method: 'POST', body: JSON.stringify({ tagIds: [tag.id], page, size: 250, order: 'desc' }) })).json();
  const stats = page === 1 ? await (await immich('/api/search/statistics', { method: 'POST', body: JSON.stringify({ tagIds: [tag.id] }) })).json().catch(() => ({})) : {};
  return { tag: value, total: stats.total ?? null, web: immichWeb(), nextPage: j.assets.nextPage ? Number(j.assets.nextPage) : null,
    items: j.assets.items.filter((a) => !a.isTrashed).map((a) => ({ ...brief(a), kind: assetKind(a, []) })) };
}
// Puts a tag (made if it doesn't exist) on photos: the photo view's "post to DeviantArt" uses it for the tag that
// immich_deviantart.py watches for.
async function addTag(value, ids) {
  ids = [...new Set(ids.filter((id) => /^[0-9a-f-]{36}$/.test(id)))];
  if (!ids.length) throw httpError(400, 'No photos given');
  const [tag] = await (await immich('/api/tags', { method: 'PUT', body: JSON.stringify({ tags: [value] }) })).json();
  await immich('/api/tags/assets', { method: 'PUT', body: JSON.stringify({ tagIds: [tag.id], assetIds: ids }) });
  tagList = null; photoCache.clear();
  return { ok: true, tagged: ids.length };
}
const sameTag = (raw, value) => raw.replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase() === value.toLowerCase();
async function untag(value, ids, user) {
  const tag = await findTag(value);
  if (!tag) throw httpError(404, 'No such tag');
  ids = [...new Set(ids.filter((id) => /^[0-9a-f-]{36}$/.test(id)))];
  if (!ids.length) throw httpError(400, 'No photos given');
  await immich(`/api/tags/${tag.id}/assets`, { method: 'DELETE', body: JSON.stringify({ ids }) });
  const items = [];
  for (let i = 0; i < ids.length; i += 8) {
    items.push(...await Promise.all(ids.slice(i, i + 8).map(async (id) => {
      const rec = { ...((await souldoxRecord(id).catch(() => null)) || {}) };
      rec.removed = [...new Set([...(rec.removed || []), value])];
      if (rec.booru) rec.booru = rec.booru.filter((b) => !sameTag(b, value));
      if (rec.characters && value.startsWith('Character/')) rec.characters = rec.characters.filter((c) => !sameTag(c, value.slice(10)));
      return { assetId: id, key: 'souldox', value: rec };
    })));
  }
  for (let i = 0; i < items.length; i += 100) await immich('/api/assets/metadata', { method: 'PUT', body: JSON.stringify({ items: items.slice(i, i + 100) }) });
  fs.appendFileSync(path.join(require('../scripts/lib/paths').INDEX, 'tag-removals.jsonl'), JSON.stringify({ at: new Date().toISOString(), user, tag: value, ids }) + '\n');
  if (tagCounts && typeof tagCounts.counts[value] === 'number') tagCounts.counts[value] = Math.max(0, tagCounts.counts[value] - ids.length);
  photoCache.clear();
  return { ok: true, removed: ids.length };
}
// Immich v3 gives durations in milliseconds (older versions as "H:MM:SS.ffffff")
function clock(d) {
  let sec = typeof d === 'number' ? d / 1000 : String(d).split(':').reduce((t, x) => t * 60 + Number(x), 0);
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, r = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
async function proxyThumb(res, id, size) {
  const r = await immich(`/api/assets/${id}/thumbnail?size=${size}`, { headers: { Accept: 'image/*' } });
  res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
  res.end(Buffer.from(await r.arrayBuffer()));
}

// Reviews: side-by-side comparisons an agent leaves for the reader to judge (caption models, say). Each lives in
// <index>/reviews/<name>/ as review.json plus its images, and each reader's picks go to picks-<user>.json there,
// for the agent to read back. review.json: { title, intro, options: [names], items: [{ id, file, label, context,
// results: { option: { text, detail, seconds } } }] }
const REVIEWS = () => path.join(require('../scripts/lib/paths').INDEX, 'reviews');
function listReviews() {
  if (!fs.existsSync(REVIEWS())) return [];
  return fs.readdirSync(REVIEWS()).filter((d) => fs.existsSync(path.join(REVIEWS(), d, 'review.json'))).map((d) => {
    const r = JSON.parse(fs.readFileSync(path.join(REVIEWS(), d, 'review.json'), 'utf8'));
    return { name: d, title: r.title, items: (r.items || []).length };
  });
}
function reviewData(name, user) {
  const dir = path.join(REVIEWS(), name);
  if (!fs.existsSync(path.join(dir, 'review.json'))) return null;
  const r = JSON.parse(fs.readFileSync(path.join(dir, 'review.json'), 'utf8'));
  const picks = path.join(dir, `picks-${user}.json`);
  r.picks = fs.existsSync(picks) ? JSON.parse(fs.readFileSync(picks, 'utf8')) : {};
  return r;
}
function savePick(name, user, item, choice, note) {
  const dir = path.join(REVIEWS(), name);
  if (!fs.existsSync(path.join(dir, 'review.json'))) throw httpError(404, 'Not found');
  const file = path.join(dir, `picks-${user}.json`);
  const picks = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  picks[item] = { choice, note, at: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(picks, null, 1));
  return { ok: true };
}
function serveReviewFile(res, name, file) {
  const f = path.join(REVIEWS(), name, file);
  if (!f.startsWith(path.join(REVIEWS(), name) + path.sep) || !fs.existsSync(f)) throw httpError(404, 'Not found');
  const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' }[path.extname(f).toLowerCase()];
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' });
  res.end(fs.readFileSync(f));
}

// Who was around week by week, from scripts/orbit.js (in the search index folder); re-read when it changes
let orbitCache = { mtime: 0, data: null };
function orbitData() {
  const file = path.join(require('../scripts/lib/paths').INDEX, 'orbit.json');
  let st;
  try { st = fs.statSync(file); } catch { return { missing: true, command: 'node scripts/orbit.js' }; }
  if (st.mtimeMs !== orbitCache.mtime) orbitCache = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  return orbitCache.data;
}

// A day page's comments, each one about a line (or a record behind one) with where that line is now: `where` is
// { event: its place among the day's events, line: how it reads now, how: 'text' | 'label' | 'start' }, or
// { gone: true } when no line of the day is that one any more (the comment then shows with the page's own).
function placed(list, page) {
  const day = /^d\/(\d{4}-\d{2}-\d{2})$/.exec(page || '');
  if (!day || !list.some((c) => c.target && c.target.line)) return list;
  const events = store.events(day[1]) || [];   // (none: the day itself is gone)
  const lines = events.map((e) => ({ text: e.line, origin: e.origin || null }));
  return list.map((c) => {
    if (!c.target || !c.target.line) return c;
    const hit = comments.resolveLine(c.target.line, lines);
    return { ...c, where: hit ? { event: hit.index, line: events[hit.index].line, how: hit.how } : { gone: true } };
  });
}

// Which of a drawer's records each of these comments is about: [{ id, record: its place among them or null (not
// in the current exports), how: 'id' | 'content' | null }]
function recordComments(ids, records) {
  const all = new Map(state.listComments(ROOT).map((c) => [c.id, c]));
  const cands = records.map((rec) => (rec.ref ? { plugin: rec.ref.plugin || null, id: rec.ref.id, time: rec.ref.time, text: rec.ref.text ?? rec.text } : { plugin: null, time: undefined, text: '' }));
  const out = [];
  for (const id of ids) {
    const c = all.get(id);
    if (!c || !c.target || !c.target.record) continue;
    const hit = comments.resolveRecord(c.target.record, cands, (plugin) => sources.identity(plugin) === 'content');
    out.push({ id, record: hit && records[hit.index].ref ? hit.index : null, how: hit ? hit.how : null });
  }
  return out;
}

// A question with the viewer's id and title for the page it's about.
function withPage(x) {
  const page = pathToId(x.path), info = store.page(page);
  return { ...x, page, title: info ? info.title : x.title, exists: Boolean(info) };
}

// Genetics: annotate-genome.js's variants.jsonl in each config.genetics folder, as one row per finding, filtered
// and paged here (there are tens of thousands of trait associations)
let genCache = null;
function geneticsRows() {
  const outs = (config.genetics || []).map((g) => ({ name: g.name, file: path.join(ROOT, g.out || 'genetics', 'variants.jsonl') }));
  const stamp = outs.map((o) => { try { return fs.statSync(o.file).mtimeMs; } catch { return 0; } }).join(',');
  if (genCache && genCache.stamp === stamp) return genCache;
  const rows = [];
  for (const o of outs) {
    let text = '';
    try { text = fs.readFileSync(o.file, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const v = JSON.parse(line);
      const base = { person: o.name, rsid: v.rsid, chr: v.chr, pos: v.pos, genotype: v.genotype, gene: v.gene || '' };
      for (const c of v.clinvar || []) rows.push({ ...base, source: 'ClinVar', gene: c.gene || base.gene, what: c.conditions.join('; ') || '(no condition named)', label: c.significance, detail: `${c.zygosity}; review: ${c.review}`, rank: (/pathogenic/i.test(c.significance) && !/conflicting/i.test(c.significance) ? 0 : 1) * 10 - c.stars, evidence: '★'.repeat(c.stars) || '0★' });
      for (const a of v.pharmgkb || []) rows.push({ ...base, source: 'PharmGKB', gene: a.gene || base.gene, what: a.drugs, label: `${a.category}${a.phenotypes ? ` · ${a.phenotypes}` : ''}`, detail: a.text, rank: ['1A', '1B', '2A', '2B', '3'].indexOf(a.level), evidence: `level ${a.level}`, url: a.url });
      for (const a of v.gwas || []) rows.push({ ...base, source: 'GWAS', what: a.mapped || a.trait, label: a.trait, detail: `${a.copies} cop${a.copies === 1 ? 'y' : 'ies'} of ${a.risk}${a.or != null ? `; OR/beta ${a.or}` : ''}${a.freq ? `; risk allele frequency ${a.freq}` : ''} (${a.author} ${a.year}, PMID ${a.pmid})`, rank: Math.log10(a.p), evidence: a.p < 1e-300 ? "p < 1e-300" : `p ${a.p.toExponential(0)}`, or: a.or, copies: a.copies, url: a.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${a.pmid}/` : null });
    }
  }
  const counts = {};
  for (const r of rows) counts[r.source] = (counts[r.source] || 0) + 1;
  genCache = { stamp, rows, counts, people: outs.map((o) => o.name) };
  return genCache;
}
function geneticsQuery(q) {
  const { rows, counts, people } = geneticsRows();
  const source = q.get('source') || '', text = (q.get('q') || '').toLowerCase().trim(), strong = q.get('strong') === '1';
  const page = Math.max(1, Number(q.get('page')) || 1), per = 200;
  const words = text.split(/\s+/).filter(Boolean);
  const hit = rows.filter((r) => (!source || r.source === source)
    && (!strong || (r.source === 'ClinVar' ? r.rank < 10 || r.evidence !== '0★' : r.source === 'PharmGKB' ? r.rank < 4 : r.or >= 1.3 && r.or < 20 && r.rank <= -10))
    && words.every((w) => `${r.rsid} ${r.gene} ${r.what} ${r.label} ${r.detail}`.toLowerCase().includes(w)));
  hit.sort((a, b) => a.source.localeCompare(b.source) || a.rank - b.rank);
  return { people, counts, total: hit.length, page, per, rows: hit.slice((page - 1) * per, page * per) };
}

function found(res, data) { if (!data) throw httpError(404, 'Not found'); send(res, 200, data); }

// The archive is a git repo: for reads older than the snapshot store, the last commit before the
// read time is the closest record of what the page looked like then.
function gitVersionBefore(rel, isoTime) {
  try {
    const opts = { cwd: ROOT, windowsHide: true, timeout: 15000, maxBuffer: 16e6, encoding: 'utf8' };
    const sha = execFileSync('git', ['log', '-1', '--format=%H', `--before=${isoTime}`, '--', rel], opts).trim();
    if (!sha) return null;
    return execFileSync('git', ['show', `${sha}:${rel}`], opts);
  } catch { return null; }
}

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) {
      // Unknown paths without an extension are app routes: hand them the shell.
      if (!path.extname(pathname)) return serveStatic(res, '/');
      res.writeHead(404); return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  if (!hostAllowed(req.headers.host)) { res.writeHead(403); return res.end('Forbidden host'); }
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end('Bad request'); }
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'Method not allowed');
    serveStatic(res, url.pathname);
  } catch (e) {
    if (!e.status) log(`error ${req.method} ${url.pathname}: ${e.stack || e.message}`);
    if (res.headersSent) return res.destroy();
    send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server; see its log.' });
  }
});

// the activity log (sources/viewer.js reads it) starts with the reads, comments and answers already on record
try { const n = state.backfillActivity(RAW, ROOT); if (n) log(`activity log started with ${n} earlier reads, comments and answers`); } catch (e) { log(`activity log: ${e.message}`); }

function listen(bind) {
  server.once('error', (e) => {
    if (bind === '::' && !process.env.SOULDOX_BIND && /EAFNOSUPPORT|EADDRNOTAVAIL|EINVAL/.test(e.code || '')) { log('IPv6 unavailable, binding IPv4 only'); return listen('0.0.0.0'); }
    log(`cannot listen on ${bind}:${PORT}: ${e.message}`); process.exit(1);
  });
  server.listen(PORT, bind, () => {
    const everywhere = bind === '::' || bind === '0.0.0.0';
    log(`Soul Dox viewer on http://${everywhere ? 'localhost' : bind}:${PORT} (archive: ${ROOT}; raw sources: ${RAW}${fs.existsSync(RAW) ? '' : ' — missing'})`);
    const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
    if (everywhere && ips.length) log(`also reachable at ${ips.map((ip) => `http://${ip}:${PORT}`).join('  ')}`);
    log(LOCKED ? `login required; users: ${[...USERS.keys()].join(', ')}` : 'no passcode set (SOULDOX_USERS or SOULDOX_PASSCODE) — anyone on your LAN or tailnet can read the archive');
  });
}
listen(BIND);
