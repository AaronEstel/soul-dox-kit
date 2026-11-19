// Soul Dox viewer — data layer.
// Reads the markdown archive (timeline, people, memory, life, meta) into memory once,
// re-reads when files change, and answers the questions the web UI asks.
// No dependencies. Everything here is derived from the files; nothing is written back.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../scripts/lib/config');

// Short content hash, used to tell whether a page changed since a user last read it.
const hashOf = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

// Platform families used to group daily events. Longest names first so
// "Google Play Games" wins over "Google Play". Anything else keeps its own label.
const FAMILIES = ['Google Play Games', 'Google Calendar', 'Google Photos', 'Google Drive', 'Google Voice',
  'Google Tasks', 'Google Maps', 'Google Keep', 'Google Chat', 'Google Play', 'Google Fit', 'Prime Video',
  '750 Words', 'DeviantArt', 'Messenger', 'Instagram', 'Facebook', 'Twitter', 'Bluesky', 'Discord', 'Patreon',
  'Spotify', 'Netflix', 'YouTube', 'ChatGPT', 'Audible', 'Amazon', 'Reddit', 'Kindle', 'Claude', 'Chrome',
  'TikTok', 'Alexa', 'Gmail', 'Grok', 'Roam', 'Zulip', 'Telegram', 'Claude Code'].sort((a, b) => b.length - a.length);

const HONORIFICS = ['Aunt', 'Uncle', 'Grandma', 'Grandpa', 'Cousin'];
const SELF_NAMES = [config.owner.name];       // never a mention of someone else
// First names that are also ordinary words ("Christmas Eve"), or that public figures or other people in
// the archive share: matched by full name only (config.viewer.notNames).
const NOT_NAMES = config.viewer.notNames;
const MIN_SHORT = 3;                // shortest standalone first name / nickname
const MIN_HANDLE = 5;               // shortest platform handle worth matching
const DOC_DIRS = ['memory', 'life', 'meta', 'genetics'];
// when a summary is due and when it's stale: the same rules rollup-status.js prints by
const { FIRST_YEAR, SPARSE_DAYS, YEARLY_ONLY_DAYS, sourceKey, staleReasons: staleWhy } = require('../scripts/lib/rollup-rules');
const staleReasons = (stamp, now) => staleWhy(stamp, now).map((r) => r.text);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const readIf = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
// A file's text, or something made from it, kept until its size or modified time changes.
const kept = new Map(); // file -> { key, value }
function keep(file, make = (text) => text) {
  let st;
  try { st = fs.statSync(file); } catch { kept.delete(file); return null; }
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = kept.get(file);
  if (hit && hit.key === key) return hit.value;
  const text = readIf(file);
  if (text === null) return null;
  const value = make(text);
  kept.set(file, { key, value });
  return value;
}
const listMd = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort(); } catch { return []; } };

function familyOf(label) {
  const p = label.replace(/\s*@\S+/g, '').replace(/\s*\(.*?\)/g, '').replace(/\s*\[.*?\]/g, '').trim();
  for (const f of FAMILIES) if (p === f || p.startsWith(f + ' ') || p.startsWith(f + ':')) return f;
  return p.split(':')[0].trim() || 'Other';
}

// ---- parsing ---------------------------------------------------------------

function parseDay(date, md) {
  const events = [];
  const rest = [];
  let section = null;
  for (const line of md.split('\n')) {
    if (/^#\s/.test(line)) continue;
    const h = line.match(/^##\s+(.+)/);
    if (h) { section = h[1].trim().toLowerCase(); if (section !== 'events') rest.push(line); continue; }
    if (section !== 'events') { if (section) rest.push(line); continue; }
    const last = events[events.length - 1];
    // A bullet starts a new event when it has the bold platform prefix or its own source tag;
    // an unmarked bullet after an event is a continuation (nested points written at column 0).
    if (/^- /.test(line) && (/^- \*\*/.test(line) || /\*Source: /.test(line) || !last)) events.push({ raw: line });
    else if (last && line.trim()) last.raw += '\n' + line;
  }
  const families = {};
  const sources = {};
  const textParts = [];
  const out = events.map(({ raw }) => {
    const m = raw.match(/^- \*\*([^*]+)\*\*:?\s*/);
    const label = m ? m[1].trim() : null;
    const family = label ? familyOf(label) : 'Other';
    let body = m ? raw.slice(m[0].length) : raw.slice(2);
    let source = null;
    const s = body.match(/\s*[—–-]?\s*\*Source:\s*([^*]+)\*/);
    if (s) { source = s[1].trim(); body = (body.slice(0, s.index) + body.slice(s.index + s[0].length)).trim(); }
    body = body.replace(/^[—–-]\s+/, '');
    let sub = label || '';
    if (label && label !== family) {
      sub = label.startsWith(family) ? label.slice(family.length).replace(/^[\s:]+/, '') : label;
    } else sub = '';
    families[family] = (families[family] || 0) + 1;
    if (source) { const k = sourceKey(source); sources[k] = (sources[k] || 0) + 1; }
    textParts.push((label ? label + ': ' : '') + body);
    return { family, label, sub, text: body, source };
  });
  const notes = rest.join('\n').trim();
  if (notes) textParts.push(notes);
  return { date, md, hash: hashOf(md), events: out, notes, families, sources, text: textParts.join('\n') };
}

function sections(md) {
  const out = {};
  let cur = '_intro';
  const buf = { _intro: [] };
  for (const line of md.split('\n')) {
    const h = line.match(/^##\s+(.+)/);
    if (h) { cur = h[1].trim(); buf[cur] = []; continue; }
    buf[cur].push(line);
  }
  for (const [k, v] of Object.entries(buf)) out[k] = v.join('\n').trim();
  return out;
}

function parseSummary(id, md) {
  const title = (md.match(/^#\s+(.+)$/m) || [])[1] || id;
  const stampM = md.match(/<!-- rollup: (\{.*\}) -->/);
  let stamp = null;
  if (stampM) { try { stamp = JSON.parse(stampM[1]); } catch { stamp = null; } }
  const secs = sections(md);
  const notable = [];
  for (const m of (secs['Notable Days'] || '').matchAll(/^- \*\*(\d{4}-\d{2}-\d{2})\*\*\s*[—–-]?\s*(.*)$/gm)) {
    notable.push({ date: m[1], text: m[2].trim() });
  }
  const body = md.replace(/\n*<!-- rollup: .* -->\n?/, '').trim();
  return { id, title: title.replace(/^\S+\s*[—–-]\s*/, '') || title, heading: title, md: body, hash: hashOf(body), notable, stamp, stamped: Boolean(stampM) };
}

// ---- people --------------------------------------------------------------------

function cleanName(name) {
  return name.replace(/\s*\([^)]*\)/g, '').replace(/\s*"[^"]*"/g, '').replace(/\s+/g, ' ').trim();
}

function buildPeople(root) {
  const dir = path.join(root, 'people');
  let aliases = {};
  try { aliases = JSON.parse(fs.readFileSync(path.join(root, 'meta', 'aliases.json'), 'utf8')); } catch {}
  const people = [];
  for (const f of listMd(dir)) {
    const md = keep(path.join(dir, f));
    if (md === null) continue;
    const slug = f.slice(0, -3);
    const name = (md.match(/^#\s+(.+)$/m) || [])[1]?.trim() || slug;
    const relationship = (md.match(/\*\*Relationship:\*\*\s*(.+)/) || [])[1]?.trim() || '';
    const full = cleanName(name);
    const tokens = full.split(' ').filter(Boolean);
    const strong = [];
    const short = [];
    if (tokens.length > 1 && !SELF_NAMES.includes(tokens[0])) strong.push(full);
    else if (tokens.length === 1 && tokens[0].length >= MIN_SHORT && !SELF_NAMES.includes(tokens[0])) short.push(tokens[0]);
    if (tokens.length > 1) {
      const first = HONORIFICS.includes(tokens[0]) ? tokens.slice(0, 2).join(' ') : tokens[0];
      if (first.length >= MIN_SHORT && !SELF_NAMES.includes(first) && !NOT_NAMES.includes(first)) short.push(first);
      if (tokens.length >= 3 && !HONORIFICS.includes(tokens[0])) short.push(tokens.slice(0, 2).join(' '));
    }
    for (const m of name.matchAll(/\(([^)]+)\)/g)) {
      const inner = m[1].trim();
      if (/^[\w.-]+$/.test(inner) && inner.length >= MIN_HANDLE - 1) short.push(inner);
    }
    for (const m of name.matchAll(/"([^"]+)"/g)) if (m[1].length >= MIN_SHORT) short.push(m[1]);
    const handles = [];
    for (const a of aliases[slug]?.aliases || []) {
      if (a.name && a.name.length >= MIN_HANDLE) { short.push(a.name); handles.push(a); }
    }
    people.push({ slug, name, relationship, md, hash: hashOf(md), full, strong, short: [...new Set(short)], handles, mentions: new Map() });
  }
  // A short pattern (first name, nickname, handle) only counts when exactly one dossier claims it.
  const claims = new Map();
  for (const p of people) for (const s of p.short) claims.set(s, (claims.get(s) || 0) + 1);
  const fullNames = new Set(people.flatMap((p) => p.strong));
  const patternMap = new Map(); // pattern -> slug
  for (const p of people) {
    p.patterns = [...p.strong, ...p.short.filter((s) => claims.get(s) === 1 && !fullNames.has(s))];
    for (const pat of p.patterns) patternMap.set(pat, p.slug);
  }
  const pats = [...patternMap.keys()].sort((a, b) => b.length - a.length);
  const regex = pats.length ? new RegExp(`(?<![\\w@/])(?:${pats.map(esc).join('|')})(?![\\w])`, 'g') : null;
  return { people, patternMap, regex, aliases };
}

// ---- build ---------------------------------------------------------------------

// Parsed daily files, keyed by filename, kept across rebuilds so a change to one file
// only re-reads that file (reading all 5,800 from disk is what makes a cold build slow).
const dayCache = new Map(); // file -> { key, day }
// Docs the same way: path -> { key, md, hash, title }, so a request never reads them from disk
const docCache = new Map();
function cachedDoc(root, rel) {
  let st;
  try { st = fs.statSync(path.join(root, rel)); } catch { docCache.delete(rel); return null; }
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = docCache.get(rel);
  if (hit && hit.key === key) return hit;
  const md = readIf(path.join(root, rel));
  if (md === null) return null;
  const doc = { key, md, hash: hashOf(md), title: ((md.match(/^#\s+(.+)$/m) || [])[1] || '').trim() };
  docCache.set(rel, doc);
  return doc;
}

// `changed` (a Set of daily filenames the watcher reported) lets a rebuild skip even the stat
// call for everything else; null means check every file.
function build(root, { changed = null } = {}) {
  const t0 = Date.now();
  const dailyDir = path.join(root, 'timeline', 'daily');
  const days = new Map();
  const seen = new Set();
  for (const f of listMd(dailyDir)) {
    const date = f.slice(0, -3);
    if (!DATE_RE.test(date)) continue;
    const file = path.join(dailyDir, f);
    seen.add(f);
    const hit = dayCache.get(f);
    if (hit && changed && !changed.has(f)) { days.set(date, hit.day); continue; }
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    const key = `${st.size}:${st.mtimeMs}`;
    if (hit && hit.key === key) { days.set(date, hit.day); continue; }
    const md = readIf(file);
    if (md === null) continue;
    const day = parseDay(date, md);
    dayCache.set(f, { key, day });
    days.set(date, day);
  }
  for (const f of [...dayCache.keys()]) if (!seen.has(f)) dayCache.delete(f);
  const dates = [...days.keys()].sort();
  const timings = { parse: Date.now() - t0 };

  const months = new Map();
  for (const f of listMd(path.join(root, 'timeline', 'monthly'))) {
    const id = f.slice(0, -3);
    if (!/^\d{4}-\d{2}$/.test(id)) continue;
    const sum = keep(path.join(root, 'timeline', 'monthly', f), (md) => parseSummary(id, md));
    if (sum) months.set(id, sum);
  }
  const years = new Map();
  for (const f of listMd(path.join(root, 'timeline', 'yearly'))) {
    const id = f.slice(0, -3);
    if (!/^\d{4}$/.test(id)) continue;
    const sum = keep(path.join(root, 'timeline', 'yearly', f), (md) => parseSummary(id, md));
    if (sum) years.set(id, sum);
  }

  const { people, patternMap, regex, aliases } = buildPeople(root);
  timings.summaries = Date.now() - t0 - timings.parse;
  const bySlug = new Map(people.map((p) => [p.slug, p]));
  // Matching every day against every name is the slow part of a rebuild, so a day keeps its result until its
  // file changes or the names do (a dossier added or renamed, an alias learned).
  const namesKey = [...patternMap].map(([pat, slug]) => `${pat}=${slug}`).join('|');
  for (const day of days.values()) {
    if (day.namesKey !== namesKey) {
      day.people = {};
      day.namesKey = namesKey;
      if (regex) for (const m of day.text.matchAll(regex)) {
        const slug = patternMap.get(m[0]);
        if (slug) day.people[slug] = (day.people[slug] || 0) + 1;
      }
    }
    for (const [slug, n] of Object.entries(day.people)) bySlug.get(slug).mentions.set(day.date, n);
  }
  for (const p of people) {
    p.total = 0; p.days = p.mentions.size; p.byYear = {}; p.byMonth = {};
    for (const [d, n] of p.mentions) {
      p.total += n;
      p.byYear[d.slice(0, 4)] = (p.byYear[d.slice(0, 4)] || 0) + n;
      p.byMonth[d.slice(0, 7)] = (p.byMonth[d.slice(0, 7)] || 0) + n;
    }
    const ds = [...p.mentions.keys()].sort();
    p.first = ds[0] || null; p.last = ds[ds.length - 1] || null;
  }

  timings.people = Date.now() - t0 - timings.parse - timings.summaries;

  // Family totals, in a fixed order so colors stay with the family across every view.
  const famTotals = {};
  for (const day of days.values()) for (const [f, n] of Object.entries(day.families)) famTotals[f] = (famTotals[f] || 0) + n;
  const families = Object.entries(famTotals).sort((a, b) => b[1] - a[1]).map(([name, total]) => ({ name, total }));

  // Docs: README plus every markdown file under memory/, life/, meta/, genetics/ (two levels deep).
  const docs = [];
  const addDoc = (rel, group, title) => { const d = cachedDoc(root, rel); if (d) docs.push({ path: rel, group, title: title || d.title || rel.split('/').pop().slice(0, -3), md: d.md, hash: d.hash }); };
  addDoc('README.md', 'root', 'README');
  for (const g of DOC_DIRS) {
    const walk = (rel, depth) => {
      let entries = [];
      try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const r = `${rel}/${e.name}`;
        if (e.isDirectory() && depth < 2 && e.name !== 'agent-logs') walk(r, depth + 1);
        else if (e.isFile() && e.name.endsWith('.md') && r !== 'meta/comments.md' && r !== 'meta/questions.md') addDoc(r, g); // comments and questions have their own pages
      }
    };
    walk(g, 0);
  }

  const docByPath = new Map(docs.map((d) => [d.path, d]));
  for (const rel of [...docCache.keys()]) if (!docByPath.has(rel)) docCache.delete(rel);
  return { root, days, dates, months, years, people, bySlug, aliases, families, docs, docByPath, periods: new Map(), builtAt: new Date().toISOString(), buildMs: Date.now() - t0, timings };
}

// ---- queries ---------------------------------------------------------------------

function sumInto(target, src) { for (const [k, n] of Object.entries(src)) target[k] = (target[k] || 0) + n; return target; }
function topEntries(obj, n) { return Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n); }

function dayStats(day) {
  let events = 0;
  for (const n of Object.values(day.families)) events += n;
  return { date: day.date, events, families: day.families, people: day.people };
}

// The days of a year or month, and their totals, worked out once per build rather than by scanning every day
// for each month on each request.
function periodDays(S, prefix) {
  if (!S.byPeriod) {
    S.byPeriod = new Map();
    for (const d of S.dates) for (const p of [d.slice(0, 4), d.slice(0, 7)]) (S.byPeriod.get(p) || S.byPeriod.set(p, []).get(p)).push(S.days.get(d));
  }
  return S.byPeriod.get(prefix) || [];
}

function periodSummary(S, prefix) {
  const hit = S.periods.get(prefix);
  if (hit) return hit;
  const sum = periodTotals(periodDays(S, prefix));
  S.periods.set(prefix, sum);
  return sum;
}
function periodTotals(ds) {
  const families = {};
  const people = {};
  const sources = {};
  let events = 0;
  for (const d of ds) {
    sumInto(families, d.families); sumInto(people, d.people); sumInto(sources, d.sources);
    for (const n of Object.values(d.families)) events += n;
  }
  return { days: ds.length, events, families, people, sources };
}

function summaryState(S, id, now) {
  const s = id.length === 4 ? S.years.get(id) : S.months.get(id);
  if (!s) return { exists: false, stale: false, reasons: [] };
  const reasons = s.stamped ? staleReasons(s.stamp, now) : ['no stamp (written before tracking)'];
  return { exists: true, stale: reasons.length > 0, reasons, title: s.title, date: s.stamp?.date || null };
}

function peopleTop(S, counts, n) {
  return topEntries(counts, n).map(([slug, mentions]) => {
    const p = S.bySlug.get(slug);
    return { slug, name: p?.name || slug, mentions };
  });
}

// ---- pages and reading state ------------------------------------------------------------
// A page id is what the UI puts after "#/": d/2019-06-09, m/2019-06, y/2019, p/slug, doc/path.

function pageInfo(S, id) {
  let m;
  if ((m = id.match(/^d\/(\d{4}-\d{2}-\d{2})$/))) { const d = S.days.get(m[1]); return d ? { id, kind: 'day', title: m[1], path: `timeline/daily/${m[1]}.md`, hash: d.hash, md: d.md } : null; }
  if ((m = id.match(/^m\/(\d{4}-\d{2})$/))) { const s = S.months.get(m[1]); return s ? { id, kind: 'month', title: s.heading, path: `timeline/monthly/${m[1]}.md`, hash: s.hash, md: s.md } : null; }
  if ((m = id.match(/^y\/(\d{4})$/))) { const s = S.years.get(m[1]); return s ? { id, kind: 'year', title: s.heading, path: `timeline/yearly/${m[1]}.md`, hash: s.hash, md: s.md } : null; }
  if ((m = id.match(/^p\/([a-z0-9-]+)$/))) { const p = S.bySlug.get(m[1]); return p ? { id, kind: 'person', title: p.name, path: `people/${m[1]}.md`, hash: p.hash, md: p.md } : null; }
  if ((m = id.match(/^doc\/(.+)$/))) {
    const d = S.docByPath.get(m[1]);   // a listed doc is already read; anything else is read now
    if (d) return { id, kind: 'doc', title: (d.md.match(/^#\s+(.+)$/m) || [])[1] || m[1], path: m[1], hash: d.hash, md: d.md };
    const x = docRead(S, m[1]);
    return x ? { id, kind: 'doc', title: (x.md.match(/^#\s+(.+)$/m) || [])[1] || m[1], path: m[1], hash: hashOf(x.md), md: x.md } : null;
  }
  return null;
}

// Reading order through the timeline: a month's days, then that month's summary, month after
// month, with the year's summary after December. prev/next and "next unread" follow it.
function readingOrder(S) {
  if (S.order) return S.order;
  const byMonth = new Map();
  for (const d of S.dates) { const m = d.slice(0, 7); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(d); }
  const months = [...new Set([...byMonth.keys(), ...S.months.keys()])].sort();
  const years = [...new Set([...months.map((m) => m.slice(0, 4)), ...S.years.keys()])].sort();
  const order = [];
  for (const y of years) {
    for (const m of months.filter((x) => x.startsWith(y))) {
      for (const d of byMonth.get(m) || []) order.push(`d/${d}`);
      if (S.months.has(m)) order.push(`m/${m}`);
    }
    if (S.years.has(y)) order.push(`y/${y}`);
  }
  S.order = order;
  S.orderIndex = new Map(order.map((id, i) => [id, i]));
  return order;
}
const brief = (id) => ({ id, kind: id[0] === 'd' ? 'day' : id[0] === 'm' ? 'month' : 'year' });
function neighbors(S, id) {
  const order = readingOrder(S);
  const i = S.orderIndex.get(id);
  if (i === undefined) return { prev: null, next: null, inOrder: false };
  return { prev: i > 0 ? brief(order[i - 1]) : null, next: i + 1 < order.length ? brief(order[i + 1]) : null, inOrder: true };
}
// The next page after `fromId` (in reading order) that this user hasn't read or that changed since.
function nextUnread(S, reads, fromId) {
  if (!reads) return null;
  const order = readingOrder(S);
  const n = order.length;
  const start = S.orderIndex.has(fromId) ? S.orderIndex.get(fromId) : -1;
  for (let k = 1; k <= n; k++) {
    const j = (start + k) % n;
    const id = order[j];
    const p = pageInfo(S, id);
    const st = readStatus(reads, id, p.hash);
    if (st === 'unread' || st === 'changed') return { ...brief(id), read: st, wrapped: j <= start };
  }
  return null;
}

// Line diff (longest common subsequence after trimming the common ends). Returns [{ t: ' '|'+'|'-', s }].
function diffLines(a, b) {
  const A = a.split('\n'), B = b.split('\n');
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const X = A.slice(pre, A.length - suf), Y = B.slice(pre, B.length - suf);
  const out = A.slice(0, pre).map((s) => ({ t: ' ', s }));
  const MAX = 1500;
  if (X.length > MAX || Y.length > MAX) { // too big to align line by line: show as a block replacement
    out.push(...X.map((s) => ({ t: '-', s })), ...Y.map((s) => ({ t: '+', s })));
  } else {
    const n = X.length, m = Y.length;
    const L = new Uint16Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * (m + 1) + j] = X[i] === Y[j] ? L[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(L[(i + 1) * (m + 1) + j], L[i * (m + 1) + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (X[i] === Y[j]) { out.push({ t: ' ', s: X[i] }); i++; j++; }
      else if (L[(i + 1) * (m + 1) + j] >= L[i * (m + 1) + j + 1]) out.push({ t: '-', s: X[i++] });
      else out.push({ t: '+', s: Y[j++] });
    }
    while (i < n) out.push({ t: '-', s: X[i++] });
    while (j < m) out.push({ t: '+', s: Y[j++] });
  }
  out.push(...A.slice(A.length - suf).map((s) => ({ t: ' ', s })));
  return out;
}

// Page id for an archive path, e.g. "timeline/daily/2019-06-09.md" -> "d/2019-06-09".
function pathToId(rel) {
  let m;
  if ((m = rel.match(/^timeline\/daily\/(\d{4}-\d{2}-\d{2})\.md$/))) return `d/${m[1]}`;
  if ((m = rel.match(/^timeline\/monthly\/(\d{4}-\d{2})\.md$/))) return `m/${m[1]}`;
  if ((m = rel.match(/^timeline\/yearly\/(\d{4})\.md$/))) return `y/${m[1]}`;
  if ((m = rel.match(/^people\/([a-z0-9-]+)\.md$/))) return `p/${m[1]}`;
  return `doc/${rel}`;
}

function allPages(S) {
  const out = [];
  for (const d of S.dates) out.push(pageInfo(S, `d/${d}`));
  for (const id of S.months.keys()) out.push(pageInfo(S, `m/${id}`));
  for (const id of S.years.keys()) out.push(pageInfo(S, `y/${id}`));
  for (const p of S.people) out.push(pageInfo(S, `p/${p.slug}`));
  for (const d of S.docs) out.push(pageInfo(S, `doc/${d.path}`));
  return out.filter(Boolean);
}

// reads: { pageId: { at, hash } } for one user; undefined when the server has no user (unlocked mode).
function readStatus(reads, id, hash) {
  if (!reads) return undefined;
  const r = reads[id];
  return !r ? 'unread' : r.hash !== hash ? 'changed' : 'read';
}
const readAt = (reads, id) => (reads && reads[id] ? reads[id].at : null);

// Everything changed or not yet seen by this user, newest first.
function whatsNew(S, reads, { limit = 400 } = {}) {
  const changed = [];
  const unread = [];
  for (const p of allPages(S)) {
    const st = readStatus(reads, p.id, p.hash);
    if (st === 'changed') changed.push({ ...p, readAt: readAt(reads, p.id) });
    else if (st === 'unread') unread.push(p);
  }
  const order = { year: 0, month: 1, person: 2, doc: 3, day: 4 };
  const byKind = (a, b) => order[a.kind] - order[b.kind] || (a.id < b.id ? 1 : -1);
  changed.sort(byKind); unread.sort(byKind);
  const counts = (list) => list.reduce((acc, p) => { acc[p.kind] = (acc[p.kind] || 0) + 1; return acc; }, {});
  const strip = ({ id, kind, title, readAt: ra }) => ({ id, kind, title, readAt: ra });
  return { changed: changed.slice(0, limit).map(strip), changedCounts: counts(changed), changedTotal: changed.length,
    unread: unread.slice(0, limit).map(strip), unreadCounts: counts(unread), unreadTotal: unread.length };
}

function overview(S, reads) {
  const yearIds = [...new Set(S.dates.map((d) => d.slice(0, 4)))].sort();
  let unreadDays = 0, changedDays = 0;
  const years = yearIds.map((y) => {
    const ys = periodSummary(S, y);
    const monthIds = [...new Set(periodDays(S, y).map((d) => d.date.slice(0, 7)))].sort();
    const months = monthIds.map((m) => {
      const ms = periodSummary(S, m);
      const st = summaryState(S, m, ms);
      let unread = 0, changed = 0;
      if (reads) for (const d of periodDays(S, m)) { const r = readStatus(reads, `d/${d.date}`, d.hash); if (r === 'unread') unread++; else if (r === 'changed') changed++; }
      unreadDays += unread; changedDays += changed;
      return { id: m, days: ms.days, events: ms.events, summary: st.exists, stale: st.stale, unread, changed,
        summaryRead: st.exists ? readStatus(reads, `m/${m}`, S.months.get(m).hash) : undefined };
    });
    const st = summaryState(S, y, ys);
    return { id: y, days: ys.days, events: ys.events, families: ys.families, months, summary: st.exists, stale: st.stale, title: st.title || null,
      summaryRead: st.exists ? readStatus(reads, `y/${y}`, S.years.get(y).hash) : undefined };
  });
  const totalEvents = years.reduce((a, y) => a + y.events, 0);
  const allPeople = {};
  for (const d of S.days.values()) sumInto(allPeople, d.people);
  let reading = null;
  if (reads) {
    const n = whatsNew(S, reads, { limit: 0 });
    reading = { unreadDays, changedDays, unreadTotal: n.unreadTotal, changedTotal: n.changedTotal, unreadCounts: n.unreadCounts, changedCounts: n.changedCounts };
  }
  return {
    builtAt: S.builtAt, buildMs: S.buildMs, reading,
    totals: { days: S.dates.length, events: totalEvents, years: yearIds.length, months: S.months.size, yearSummaries: S.years.size, people: S.people.length },
    first: S.dates[0] || null, last: S.dates[S.dates.length - 1] || null,
    years, families: S.families,
    people: peopleTop(S, allPeople, 12),
    dates: S.dates,
    peoplePatterns: S.people.map((p) => ({ slug: p.slug, name: p.name, patterns: p.patterns })),
  };
}

const withRead = (reads) => (day) => ({ ...dayStats(day), read: readStatus(reads, `d/${day.date}`, day.hash) });

function yearData(S, y, reads) {
  if (!/^\d{4}$/.test(y)) return null;
  const ys = periodSummary(S, y);
  if (!ys.days && !S.years.has(y)) return null;
  const sum = S.years.get(y) || null;
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const id = `${y}-${String(m).padStart(2, '0')}`;
    const ms = periodSummary(S, id);
    const st = summaryState(S, id, ms);
    let unread = 0, changed = 0;
    if (reads) for (const d of periodDays(S, id)) { const r = readStatus(reads, `d/${d.date}`, d.hash); if (r === 'unread') unread++; else if (r === 'changed') changed++; }
    months.push({ id, days: ms.days, events: ms.events, summary: st.exists, stale: st.stale, title: st.title || null, unread, changed });
  }
  const notable = [];
  for (const [id, m] of S.months) if (id.startsWith(y)) notable.push(...m.notable);
  const ids = [...S.years.keys(), ...new Set(S.dates.map((d) => d.slice(0, 4)))].sort();
  const uniq = [...new Set(ids)];
  const i = uniq.indexOf(y);
  return {
    id: y, title: sum?.title || null, heading: sum?.heading || null, md: sum?.md || null, stamp: sum?.stamp || null,
    state: summaryState(S, y, ys),
    read: sum ? readStatus(reads, `y/${y}`, sum.hash) : undefined, readAt: readAt(reads, `y/${y}`),
    days: periodDays(S, y).map(withRead(reads)), events: ys.events, families: ys.families, months, notable,
    people: peopleTop(S, ys.people, 15),
    // A year with a summary sits in the reading order; one without steps between year pages.
    prev: neighbors(S, `y/${y}`).prev || (uniq[i - 1] ? brief(`y/${uniq[i - 1]}`) : null),
    next: neighbors(S, `y/${y}`).next || (uniq[i + 1] ? brief(`y/${uniq[i + 1]}`) : null),
  };
}

function monthData(S, ym, reads) {
  if (!/^\d{4}-\d{2}$/.test(ym)) return null;
  const ms = periodSummary(S, ym);
  if (!ms.days && !S.months.has(ym)) return null;
  const sum = S.months.get(ym) || null;
  const ids = [...new Set([...S.months.keys(), ...S.dates.map((d) => d.slice(0, 7))])].sort();
  const i = ids.indexOf(ym);
  return {
    id: ym, title: sum?.title || null, heading: sum?.heading || null, md: sum?.md || null, stamp: sum?.stamp || null,
    state: summaryState(S, ym, ms),
    read: sum ? readStatus(reads, `m/${ym}`, sum.hash) : undefined, readAt: readAt(reads, `m/${ym}`),
    days: periodDays(S, ym).map(withRead(reads)), events: ms.events, families: ms.families, notable: sum?.notable || [],
    people: peopleTop(S, ms.people, 15),
    prev: neighbors(S, `m/${ym}`).prev || (ids[i - 1] ? brief(`m/${ids[i - 1]}`) : null),
    next: neighbors(S, `m/${ym}`).next || (ids[i + 1] ? brief(`m/${ids[i + 1]}`) : null),
    yearSummary: S.years.has(ym.slice(0, 4)),
  };
}

function dayData(S, date, reads) {
  const day = S.days.get(date);
  if (!day) return null;
  const mmdd = date.slice(5);
  const sameDay = S.dates.filter((d) => d !== date && d.slice(5) === mmdd);
  const month = S.months.get(date.slice(0, 7));
  return {
    date, md: day.md, events: day.events, notes: day.notes, families: day.families,
    read: readStatus(reads, `d/${date}`, day.hash), readAt: readAt(reads, `d/${date}`),
    people: peopleTop(S, day.people, 50),
    ...neighbors(S, `d/${date}`), sameDay,
    notable: month?.notable.find((n) => n.date === date)?.text || null,
    monthSummary: Boolean(month), yearSummary: S.years.has(date.slice(0, 4)),
  };
}

function peopleList(S, reads) {
  return S.people.map((p) => ({
    slug: p.slug, name: p.name, relationship: p.relationship, total: p.total, days: p.days,
    first: p.first, last: p.last, byYear: p.byYear, read: readStatus(reads, `p/${p.slug}`, p.hash),
  })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

function personData(S, slug, { offset = 0, limit = 200, reads } = {}) {
  const p = S.bySlug.get(slug);
  if (!p) return null;
  const all = [...p.mentions.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  const days = all.slice(offset, offset + limit)
    .map(([date, n]) => {
      const day = S.days.get(date);
      // The first event that names them, as a one-line preview.
      const hit = day.events.find((e) => p.patterns.some((pat) => (e.label || '').includes(pat) || e.text.includes(pat)));
      return { date, n, preview: hit ? (hit.label ? hit.label + ': ' : '') + hit.text.slice(0, 220) : '' };
    });
  // Dossiers that this one links to, by relative markdown link.
  const links = [...new Set([...p.md.matchAll(/\]\(([a-z0-9-]+)\.md\)/g)].map((m) => m[1]).filter((s) => S.bySlug.has(s) && s !== slug))];
  return {
    slug, name: p.name, relationship: p.relationship, md: p.md, patterns: p.patterns, handles: p.handles,
    read: readStatus(reads, `p/${slug}`, p.hash), readAt: readAt(reads, `p/${slug}`),
    total: p.total, days: p.days, first: p.first, last: p.last, byMonth: p.byMonth, byYear: p.byYear,
    mentions: days, mentionOffset: offset, mentionTotal: all.length,
    links: links.map((s) => ({ slug: s, name: S.bySlug.get(s).name })),
  };
}

// Events per month per family, for the sources chart.
function familiesByMonth(S) {
  const months = [...new Set(S.dates.map((d) => d.slice(0, 7)))].filter((m) => +m.slice(0, 4) >= FIRST_YEAR).sort();
  const idx = new Map(months.map((m, i) => [m, i]));
  const rows = {};
  for (const day of S.days.values()) {
    const i = idx.get(day.date.slice(0, 7));
    if (i === undefined) continue;
    for (const [f, n] of Object.entries(day.families)) {
      if (!rows[f]) rows[f] = new Array(months.length).fill(0);
      rows[f][i] += n;
    }
  }
  return { months, families: S.families.map((f) => f.name), rows };
}

// Citation key -> the last day (not after today) with a line from that source, for the Upkeep page
function sourceThrough(S) {
  const out = {}, now = new Date().toISOString().slice(0, 10);
  for (const d of S.days.values()) {
    if (d.date > now) continue;
    for (const k of Object.keys(d.sources)) if (!out[k] || out[k] < d.date) out[k] = d.date;
  }
  return out;
}

// Per-year rollup status, same rules as scripts/rollup-status.js.
function status(S) {
  const monthIds = [...new Set(S.dates.map((d) => d.slice(0, 7)))].filter((m) => +m.slice(0, 4) >= FIRST_YEAR).sort();
  const yearIds = [...new Set(monthIds.map((m) => m.slice(0, 4)))];
  return yearIds.map((y) => {
    const ys = periodSummary(S, y);
    const yearlyOnly = ys.days < YEARLY_ONLY_DAYS;
    const months = monthIds.filter((m) => m.startsWith(y)).map((m) => {
      const ms = periodSummary(S, m);
      const s = S.months.get(m);
      let state;
      if ((yearlyOnly || ms.days < SPARSE_DAYS) && !s) state = 'sparse';
      else if (!s) state = 'todo';
      else state = s.stamped && !staleReasons(s.stamp, ms).length ? 'current' : 'stale';
      const reasons = s ? (s.stamped ? staleReasons(s.stamp, ms) : ['no stamp']) : [];
      return { id: m, days: ms.days, events: ms.events, state, reasons };
    });
    const ySum = S.years.get(y);
    const pending = months.some((m) => m.state === 'todo' || m.state === 'stale');
    const yState = !ySum ? (pending ? 'waiting' : 'ready') : (ySum.stamped && !staleReasons(ySum.stamp, ys).length ? 'current' : 'stale');
    return { id: y, days: ys.days, events: ys.events, yearlyOnly, state: yState, months };
  });
}

// ---- search ----------------------------------------------------------------------

function parseQuery(q) {
  const terms = [];
  for (const m of q.matchAll(/"([^"]+)"|(\S+)/g)) terms.push((m[1] || m[2]).trim());
  return terms.filter(Boolean).slice(0, 8);
}

function snippet(text, re, width = 110) {
  re.lastIndex = 0;
  const m = re.exec(text);
  const i = m ? m.index : 0;
  const start = Math.max(0, i - width);
  const end = Math.min(text.length, i + (m ? m[0].length : 0) + width);
  let s = text.slice(start, end).replace(/\*Source:[^*]*\*/g, '').replace(/[*_`>#]+/g, '').replace(/\s+/g, ' ').trim();
  if (start > 0) s = '…' + s;
  if (end < text.length) s += '…';
  return s;
}

function search(S, q, { kinds, limit = 100, offset = 0, from, to } = {}) {
  const terms = parseQuery(q || '');
  if (!terms.length) return { terms, total: 0, hits: [], byYear: {}, counts: {} };
  const res = terms.map((t) => new RegExp(esc(t), 'gi'));
  const first = res[0];
  const matchesAll = (text) => res.every((re) => { re.lastIndex = 0; return re.test(text); });
  const countFirst = (text) => { first.lastIndex = 0; let n = 0; while (first.exec(text)) n++; return n; };
  const want = new Set(kinds && kinds.length ? kinds : ['day', 'month', 'year', 'person', 'doc']);
  const hits = [];
  const byYear = {};
  const counts = { day: 0, month: 0, year: 0, person: 0, doc: 0 };
  if (want.has('day')) {
    for (let i = S.dates.length - 1; i >= 0; i--) {
      const date = S.dates[i];
      if ((from && date < from) || (to && date > to)) continue;
      const day = S.days.get(date);
      if (!matchesAll(day.text)) continue;
      counts.day++;
      byYear[date.slice(0, 4)] = (byYear[date.slice(0, 4)] || 0) + 1;
      hits.push({ kind: 'day', id: date, title: date, n: countFirst(day.text), snippet: snippet(day.text, first) });
    }
  }
  const addSummaries = (map, kind) => {
    for (const [id, s] of [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))) {
      if (!matchesAll(s.md)) continue;
      counts[kind]++;
      hits.push({ kind, id, title: s.heading, n: countFirst(s.md), snippet: snippet(s.md, first) });
    }
  };
  if (want.has('month')) addSummaries(S.months, 'month');
  if (want.has('year')) addSummaries(S.years, 'year');
  if (want.has('person')) {
    for (const p of S.people) {
      const text = p.name + '\n' + p.md;
      if (!matchesAll(text)) continue;
      counts.person++;
      hits.push({ kind: 'person', id: p.slug, title: p.name, n: countFirst(text), snippet: snippet(text, first) });
    }
  }
  if (want.has('doc')) {
    for (const d of S.docs) {
      const text = d.md;
      if (!matchesAll(text)) continue;
      counts.doc++;
      hits.push({ kind: 'doc', id: d.path, title: d.title, n: countFirst(text), snippet: snippet(text, first) });
    }
  }
  // Summaries and dossiers first (few, high value), then days newest-first.
  const order = { year: 0, month: 1, person: 2, doc: 3, day: 4 };
  hits.sort((a, b) => order[a.kind] - order[b.kind] || (a.kind === 'day' ? (a.id < b.id ? 1 : -1) : b.n - a.n));
  return { terms, total: hits.length, counts, byYear, hits: hits.slice(offset, offset + limit) };
}

function docRead(S, rel) {
  if (typeof rel !== 'string' || !rel.endsWith('.md') || rel.includes('..') || rel.includes('\\')) return null;
  const ok = rel === 'README.md' || DOC_DIRS.some((d) => rel.startsWith(d + '/'));
  if (!ok) return null;
  const file = path.resolve(S.root, rel);
  if (!file.startsWith(path.resolve(S.root) + path.sep)) return null;
  const md = readIf(file);
  return md === null ? null : { path: rel, md };
}

// ---- store with change watching -------------------------------------------------------

function createStore(root, { log = () => {} } = {}) {
  let S = build(root);
  log(`indexed ${S.dates.length} days, ${S.months.size} months, ${S.years.size} years, ${S.people.length} people in ${S.buildMs}ms`);
  let timer = null;
  let building = false;
  let again = false;
  let changed = new Set(); // daily filenames reported since the last build; null = unknown, check all
  const rebuild = () => {
    if (building) { again = true; return; }
    building = true;
    const mine = changed; changed = new Set();
    try { S = build(root, { changed: mine }); log(`reindexed in ${S.buildMs}ms (${S.dates.length} days${mine ? `, ${mine.size} changed` : ''})`); }
    catch (e) { log(`reindex failed: ${e.message}`); }
    building = false;
    if (again) { again = false; schedule(); }
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(rebuild, 1500); };
  const watched = ['timeline/daily', 'timeline/monthly', 'timeline/yearly', 'people', 'memory', 'life', 'meta', 'genetics'];
  for (const rel of watched) {
    const dir = path.join(root, rel);
    if (!fs.existsSync(dir)) continue;
    try {
      const onChange = (_, name) => {
        if (name && !/\.(md|json)$/.test(name)) return;
        if (rel === 'meta' && /^(comments|questions)\.md(\.tmp-\d+)?$/.test(name || '')) return;   // the viewer's own pages; read when asked for
        if (rel === 'timeline/daily') { if (name && changed) changed.add(name); else changed = null; }
        schedule();
      };
      // doc folders have subfolders (memory/keep, life/projects): watched too where the platform can
      let w;
      try { w = fs.watch(dir, { persistent: false, recursive: !rel.startsWith('timeline/') }, onChange); }
      catch { w = fs.watch(dir, { persistent: false }, onChange); }
      w.on('error', () => { changed = null; });
    } catch (e) { log(`cannot watch ${rel}: ${e.message}`); }
  }
  return {
    get state() { return S; },
    reindex() { clearTimeout(timer); changed = null; rebuild(); return S; },
    overview: (reads) => overview(S, reads),
    year: (y, reads) => yearData(S, y, reads),
    month: (m, reads) => monthData(S, m, reads),
    day: (d, reads) => dayData(S, d, reads),
    people: (reads) => peopleList(S, reads),
    person: (slug, o) => personData(S, slug, o),
    page: (id) => pageInfo(S, id),
    pages: () => allPages(S),
    whatsNew: (reads, o) => whatsNew(S, reads, o),
    nextUnread: (reads, from) => nextUnread(S, reads, from),
    familiesByMonth: () => familiesByMonth(S),
    status: () => status(S),
    sourceThrough: () => sourceThrough(S),
    search: (q, o) => search(S, q, o),
    docs: () => S.docs.map(({ path: p, group, title }) => ({ path: p, group, title })),
    doc: (rel) => docRead(S, rel),
  };
}

module.exports = { createStore, build, parseDay, familyOf, pathToId, hashOf, diffLines, FAMILIES };
