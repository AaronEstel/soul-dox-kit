// Soul Dox viewer — single-page app. Hash routes:
//   #/                overview (life grid)        #/people        dossier index
//   #/y/2019          year (heatmap + summary)    #/p/<slug>      one person
//   #/m/2019-06       month (calendar + summary)  #/sources       sources over time + rollup status
//   #/d/2019-06-09    one day                     #/search?q=…    full-text search
//   #/orbit?w=…       who was around, week by week
//   #/tags            Immich's tags                #/tag?t=<tag>   the photos under one tag (weed out wrong ones)
//   #/docs  #/doc/<path>                           memory / life / meta documents
//   #/upkeep          what needs doing to keep the archive current
//   #/comments        the reader's comments; #/<page>?c=<id> opens a page at what one of them is about
//   #/genetics        browse the annotated DNA findings (annotate-genome.js)
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON = MONTHS.map((m) => m.slice(0, 3));
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SLOTS = 8; // categorical palette slots; everything past them is "Other"
const DATE_RE = /\b(\d{4}-\d{2}-\d{2})\b/g;
const SVG = 'http://www.w3.org/2000/svg';

const store = {
  get(k, d) { try { const v = localStorage.getItem('souldox.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('souldox.' + k, JSON.stringify(v)); } catch {} },
};

const state = {
  overview: null, dateSet: new Set(), famSlot: new Map(), peopleRe: null, peopleMap: new Map(),
  hidden: new Set(store.get('hiddenFamilies', [])), showSources: store.get('showSources', false),
  route: null, me: null, keys: null, seq: 0, restoreY: 0,
};

// ---- tiny DOM helpers ----------------------------------------------------------------

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.append(safeHtml(v));
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
// HTML from the markdown renderer, cleaned before it reaches the page. The archive is full of text other people
// wrote (messages, mail subjects, posts), and markdown passes raw HTML through, so only ordinary formatting
// elements and a few attributes are kept, and links and images must be http(s), mailto, an app route or a
// relative path. Parsed in an inert document: nothing loads or runs while it's checked.
const SAFE_TAGS = new Set('a abbr b blockquote br code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre s small span strong sub summary sup table tbody td tfoot th thead tr u ul input'.split(' '));
const SAFE_ATTRS = new Set(['href', 'src', 'alt', 'title', 'align', 'colspan', 'rowspan', 'start', 'open', 'type', 'checked', 'disabled']);
const DROP_TAGS = /^(script|style|iframe|object|embed|template|noscript|svg|math|form|textarea|select|button|link|meta|base|audio|video|source|title)$/;
const SAFE_URL = /^(?:https?:|mailto:|#|\/(?!\/)|\.{0,2}\/|[^:/?#]+(?:[/?#]|$))/i;
function safeHtml(html) {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html');
  for (const el of [...doc.body.querySelectorAll('*')]) {
    if (!el.isConnected) continue;   // inside something already removed
    const tag = el.localName;
    if (!SAFE_TAGS.has(tag)) {
      // script, style and embedded content go entirely; an unknown wrapper keeps what's inside it
      if (DROP_TAGS.test(tag)) el.remove(); else el.replaceWith(...el.childNodes);
      continue;
    }
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      if (!SAFE_ATTRS.has(name) || ((name === 'href' || name === 'src') && !SAFE_URL.test(a.value.trim()))) el.removeAttribute(a.name);
    }
    if (tag === 'input') { if (el.getAttribute('type') !== 'checkbox') el.remove(); else el.setAttribute('disabled', ''); }   // task-list boxes only
  }
  const frag = document.createDocumentFragment();
  frag.append(...doc.body.childNodes);
  return frag;
}
// replaceChildren() would render a null child as the text "null"; this drops them.
function replace(el, ...children) { el.replaceChildren(); return append(el, children); }
function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'href') el.setAttributeNS('http://www.w3.org/1999/xlink', 'href', v), el.setAttribute('href', v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) if (c) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const fmtNum = (n) => (n >= 10000 ? (n / 1000).toFixed(n >= 100000 || n % 1000 === 0 ? 0 : 1) + 'K' : Number(n || 0).toLocaleString());
const pad2 = (n) => String(n).padStart(2, '0');
function parseDate(d) { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd || 1); }
function dayName(d) { const dt = parseDate(d); return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][dt.getDay()]; }
function longDate(d) { const dt = parseDate(d); return `${dayName(d)}, ${MONTHS[dt.getMonth()]} ${dt.getDate()}, ${dt.getFullYear()}`; }
function shortDate(d) { const dt = parseDate(d); return `${MON[dt.getMonth()]} ${dt.getDate()}, ${dt.getFullYear()}`; }
function monthName(ym) { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; }
function todayStr() { const t = new Date(); return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`; }
const plural = (n, w) => `${fmtNum(n)} ${w}${n === 1 ? '' : 's'}`;

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 2500);
}

// ---- API -------------------------------------------------------------------------------

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (r.status === 401) { showLogin(); throw new Error('locked'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}
// A page's own data. If the reader has moved on by the time it arrives, it's dropped ("stale"), so a slow page
// can't paint over a newer one.
async function load(path) {
  const seq = state.seq;
  const data = await api(path);
  if (seq !== state.seq) throw new Error('stale');
  return data;
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

// ---- tooltip ---------------------------------------------------------------------------

const tip = {
  el: null,
  show(x, y, content) {
    const el = this.el || (this.el = $('#tip'));
    replace(el, content);
    el.hidden = false;
    const r = el.getBoundingClientRect();
    let left = x + 14, top = y + 14;
    if (left + r.width > innerWidth - 8) left = x - r.width - 10;
    if (top + r.height > innerHeight - 8) top = y - r.height - 10;
    el.style.left = Math.max(4, left) + 'px'; el.style.top = Math.max(4, top) + 'px';
  },
  hide() { if (this.el) this.el.hidden = true; },
};
// Hover and keyboard focus show the same readout.
function onTip(el, build) {
  const show = (e) => {
    const c = build(); if (!c) return;
    if (e.type === 'focus') { const r = el.getBoundingClientRect(); tip.show(r.left, r.bottom, c); } else tip.show(e.clientX, e.clientY, c);
  };
  el.addEventListener('pointerenter', show); el.addEventListener('pointermove', show); el.addEventListener('focus', show);
  el.addEventListener('pointerleave', () => tip.hide()); el.addEventListener('blur', () => tip.hide());
  return el;
}
const tipRow = (label, value, color) => h('div', { class: 'row' }, color ? h('span', { class: 'key', style: `background:${color}` }) : null, h('span', null, label), h('span', { class: 'v' }, value));

// ---- reading state ------------------------------------------------------------------------
// The server remembers which pages each user opened (and the content hash then); pages come
// back with read = 'unread' | 'changed' | 'read'. A page counts as read after 3 s on screen.

const READ_LABEL = { unread: 'new to you', changed: 'changed since you read it', read: 'read' };
function readChip(read, at, pageId) {
  if (!read) return null;
  if (read === 'read') return at ? h('span', { class: 'status read', title: new Date(at).toLocaleString() }, h('span', { class: 'ic' }, '✓'), `read ${shortDate(at.slice(0, 10))}`) : null;
  if (read === 'changed') return h('button', { type: 'button', class: 'status changed', title: 'Show what changed', onclick: () => openDiff(pageId) }, h('span', { class: 'ic' }, '▲'), `changed since you read it${at ? ' on ' + shortDate(at.slice(0, 10)) : ''} · show changes`);
  return h('span', { class: 'status unread' }, h('span', { class: 'ic' }, '●'), 'new to you');
}

// Jump to the next page in reading order that is new or changed for this user.
async function jumpUnread() {
  const { next } = await api(`/api/next-unread?from=${encodeURIComponent(state.pageId || '')}`);
  if (!next) return toast('Nothing left unread or changed. Nice.');
  if (next.wrapped) toast('Reached the end; wrapped around to the start.');
  location.hash = `#/${next.id}`;
}

// What changed on a page since this user last read it, shown in the drawer.
async function openDiff(pageId) {
  const head = (title, sub) => h('div', { class: 'dhead' }, h('div', { style: 'flex:1;min-width:0' }, h('h2', null, title), sub ? h('div', { class: 'small ink2', style: 'margin-top:2px' }, sub) : null), h('button', { type: 'button', onclick: () => drawer.close(), 'aria-label': 'Close' }, '✕'));
  drawer.show(head('Comparing…'), h('div', { class: 'dbody muted' }, 'Loading the page as you last saw it…'));
  let r;
  try { r = await api(`/api/diff?id=${encodeURIComponent(pageId)}`); } catch (err) { return drawer.show(head('Could not compare'), h('div', { class: 'dbody muted' }, err.message)); }
  if (!r.available) return drawer.show(head('No earlier copy'), h('div', { class: 'dbody muted' }, r.reason));
  const when = r.readAt ? new Date(r.readAt).toLocaleString() : 'last time';
  const sub = r.same ? `Identical to what you read on ${when}.` : `Since you read it on ${when}: ${r.added} line${r.added === 1 ? '' : 's'} added, ${r.removed} removed${r.via === 'git' ? ' (compared against the last commit before then)' : ''}.`;
  const body = h('div', { class: 'dbody' });
  const diff = h('div', { class: 'diff' });
  // Collapse long unchanged runs; keep 3 lines of context either side of a change.
  const CTX = 3;
  let i = 0;
  while (i < r.hunks.length) {
    if (r.hunks[i].t !== ' ') { diff.append(line(r.hunks[i])); i++; continue; }
    let j = i; while (j < r.hunks.length && r.hunks[j].t === ' ') j++;
    const run = r.hunks.slice(i, j);
    const lead = i === 0 ? 0 : CTX, trail = j === r.hunks.length ? 0 : CTX;
    if (run.length <= lead + trail + 2) run.forEach((x) => diff.append(line(x)));
    else {
      run.slice(0, lead).forEach((x) => diff.append(line(x)));
      const hidden = run.slice(lead, run.length - trail);
      const fold = h('div', { class: 'fold' }, h('button', { type: 'button', onclick: () => { fold.replaceWith(...hidden.map(line)); } }, `… ${hidden.length} unchanged lines`));
      diff.append(fold);
      run.slice(run.length - trail).forEach((x) => diff.append(line(x)));
    }
    i = j;
  }
  body.append(diff);
  drawer.show(head('What changed', sub), body);
  function line(x) { return h('div', { class: `ln ${x.t === '+' ? 'add' : x.t === '-' ? 'del' : 'ctx'}` }, h('span', { class: 'g', 'aria-label': x.t === '+' ? 'added' : x.t === '-' ? 'removed' : '' }, x.t === ' ' ? '' : x.t === '-' ? '−' : '+'), h('span', null, x.s || ' ')); }
}
function readDot(read) { return read === 'unread' || read === 'changed' ? h('span', { class: `rdot ${read}`, title: READ_LABEL[read] }) : null; }
let readTimer = null;
function trackRead(id) {
  clearTimeout(readTimer);
  if (!state.me?.user) return;
  readTimer = setTimeout(() => post('/api/read', { id }).catch(() => {}), 3000);
}

// ---- colors -----------------------------------------------------------------------------

function famSlot(name) { return state.famSlot.get(name) || 0; }
function famColor(name) { return `var(--s${famSlot(name)})`; }
function swatch(name, round) { return h('span', { class: `swatch bg-s${famSlot(name)}${round ? ' round' : ''}`, 'aria-hidden': 'true' }); }

// Sequential bins from the distribution of the non-zero values: 5 steps by quantile, 0 = none.
function binner(values) {
  const nz = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (!nz.length) return { bin: () => 0, cuts: [] };
  const q = (p) => nz[Math.min(nz.length - 1, Math.floor(p * nz.length))];
  const cuts = [q(0.2), q(0.4), q(0.6), q(0.8)];
  return { bin: (v) => (v <= 0 ? 0 : 1 + cuts.filter((c) => v > c).length), cuts };
}
function binLegend(cuts, label = 'events') {
  const parts = [h('span', null, 'fewer')];
  for (let i = 0; i <= 5; i++) parts.push(h('span', { class: `sq bin-${i}`, title: i === 0 ? 'none' : i === 5 ? `> ${cuts[3]}` : `≤ ${cuts[i - 1]}` }));
  parts.push(h('span', null, 'more ' + label));
  return h('div', { class: 'legend' }, parts);
}

// ---- markdown ---------------------------------------------------------------------------

function mdInline(text) { return typeof marked !== 'undefined' ? marked.parseInline(text) : text.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
function mdBlock(text) { return typeof marked !== 'undefined' ? marked.parse(text) : `<pre>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`; }

// Render markdown and turn dates, dossier names and relative links into app links.
function renderMd(md, opts = {}) {
  const el = h('div', { class: 'md', html: mdBlock(md || '') });
  // skipTitle: the page header already says it (a summary's or dossier's own "# Title" line)
  if (opts.skipTitle && el.firstElementChild && el.firstElementChild.localName === 'h1') el.firstElementChild.remove();
  postprocess(el, opts);
  return el;
}

function postprocess(el, { year = null, people = true, dates = true } = {}) {
  // Relative links written in the archive (people/x.md, ../timeline/daily/… etc.)
  for (const a of el.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (/^(https?:)?\/\//.test(href)) { a.target = '_blank'; a.rel = 'noopener'; continue; }
    if (href.startsWith('#')) continue;
    const clean = href.replace(/^(\.\.\/)+/, '').replace(/^\.\//, '');
    let m;
    if ((m = clean.match(/^(?:people\/)?([a-z0-9-]+)\.md$/)) && state.peopleMap.has(m[1])) a.href = `#/p/${m[1]}`;
    else if ((m = clean.match(/timeline\/daily\/(\d{4}-\d{2}-\d{2})\.md/))) a.href = `#/d/${m[1]}`;
    else if ((m = clean.match(/timeline\/monthly\/(\d{4}-\d{2})\.md/))) a.href = `#/m/${m[1]}`;
    else if ((m = clean.match(/timeline\/yearly\/(\d{4})\.md/))) a.href = `#/y/${m[1]}`;
    else if (/^(memory|life|meta|genetics)\/.*\.md$/.test(clean) || clean === 'README.md') a.href = `#/doc/${clean}`;
  }
  // Source citations: "*Source: path*"
  for (const em of el.querySelectorAll('em')) if (/^Source:/.test(em.textContent)) em.classList.add('src');
  // Month-by-month tables in yearly summaries: link the month cell.
  if (year) for (const td of el.querySelectorAll('td:first-child')) {
    const i = MONTHS.indexOf(td.textContent.trim());
    if (i >= 0) td.replaceChildren(h('a', { href: `#/m/${year}-${pad2(i + 1)}`, style: 'white-space:nowrap' }, td.textContent.trim()));
  }
  if (dates || people) linkify(el, { dates, people });
  return el;
}

// Under each outside link, what it pointed to (saved by fetch-links.js): title, site, description, and for a page
// that's gone, a link to the archived copy. Fills in after the page renders.
async function decorateLinks(root) {
  const as = [...root.querySelectorAll('a[href^="http"]')].filter((a) => !a.dataset.lp);
  if (!as.length) return;
  for (const a of as) a.dataset.lp = '1';   // claimed, so a second pass over the same page skips them
  let info;
  try { info = await post('/api/links', { urls: [...new Set(as.map((a) => a.href))].slice(0, 500) }); } catch { return; }
  const cut = (s, n) => (s && s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}…` : s);
  for (const a of as) {
    const x = info[a.href];
    if (!x) continue;
    const ts = x.via && x.via.startsWith('wayback ') ? x.via.slice(8) : null;
    a.after(h('span', { class: 'lp', title: x.excerpt || '' },
      x.title ? h('b', null, cut(x.title, 140)) : null,
      x.site ? h('span', { class: 'muted' }, ` · ${x.site}`) : null,
      x.published ? h('span', { class: 'muted' }, ` · ${x.published}`) : null,
      x.description ? ` — ${cut(x.description, 220)}` : null,
      x.status !== 'live' ? h('span', { class: 'gone' }, ` · page ${x.status}`) : null,
      ts ? [' · ', h('a', { href: `https://web.archive.org/web/${ts}/${x.url}`, target: '_blank', rel: 'noopener' }, 'archived copy')] : null));
  }
}

// Walk text nodes, wrapping dates (that exist) and dossier names in links.
const NOT_SURNAMES = /^(?:I|Jr|Sr|II|III|Mon|Tue|Wed|Thu|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|The|And|But|Then|Also|He|She|They|We|It|His|Her|Their|Facebook|Messenger|Discord|Twitter|Google)$/;
function linkify(root, { dates, people }) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('a, code, pre, .src') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    const frag = document.createDocumentFragment();
    let last = 0;
    const matches = [];
    if (dates) for (const m of text.matchAll(DATE_RE)) if (state.dateSet.has(m[1])) matches.push({ i: m.index, len: m[0].length, href: `#/d/${m[1]}`, cls: 'date' });
    if (people && state.peopleRe) {
      // a first name this text gives with a surname no dossier has ("Brian Null") is somebody else here
      const others = new Set();
      for (const m of text.matchAll(/(?<![\w@/])([A-Z][a-z]+) ([A-Z][a-z'’-]+)(?![\w])/g)) {
        if (state.peopleMap.has(m[1]) && !state.peopleMap.has(`${m[1]} ${m[2]}`) && !NOT_SURNAMES.test(m[2]) && !state.peopleMap.has(m[2])) others.add(m[1]);
      }
      for (const m of text.matchAll(state.peopleRe)) {
        const slug = state.peopleMap.get(m[0]); if (slug && !others.has(m[0])) matches.push({ i: m.index, len: m[0].length, href: `#/p/${slug}`, cls: 'person' });
      }
    }
    if (!matches.length) continue;
    matches.sort((a, b) => a.i - b.i);
    for (const m of matches) {
      if (m.i < last) continue;
      frag.append(text.slice(last, m.i), h('a', { href: m.href, class: m.cls }, text.slice(m.i, m.i + m.len)));
      last = m.i + m.len;
    }
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
}

// ---- charts -------------------------------------------------------------------------------

// GitHub-style year heatmap: one column per week, one row per weekday. Each day is a link.
function yearHeatmap(year, dayMap, { value = (d) => d.events, label = 'events', mode = 'value' } = {}) {
  const CELL = 12, GAP = 3, STEP = CELL + GAP, LEFT = 28, TOP = 18;
  const jan1 = new Date(year, 0, 1), dec31 = new Date(year, 11, 31);
  const firstDow = jan1.getDay();
  const nWeeks = Math.ceil((firstDow + (dec31 - jan1) / 864e5 + 1) / 7);
  const W = LEFT + nWeeks * STEP, H = TOP + 7 * STEP;
  const vals = [...dayMap.values()].map(value);
  const { bin, cuts } = binner(vals);
  const el = svg('svg', { class: 'chart heat', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `Daily ${label} in ${year}` });
  for (const [i, lbl] of [[1, 'Mon'], [3, 'Wed'], [5, 'Fri']]) el.append(svg('text', { x: 0, y: TOP + i * STEP + CELL - 2 }, lbl));
  let lastMonth = -1;
  const today = todayStr();
  for (let d = new Date(jan1); d <= dec31; d.setDate(d.getDate() + 1)) {
    const idx = Math.floor((firstDow + (d - jan1) / 864e5 + 0.5) / 7);
    const x = LEFT + idx * STEP, y = TOP + d.getDay() * STEP;
    if (d.getMonth() !== lastMonth) { lastMonth = d.getMonth(); el.append(svg('text', { x, y: TOP - 6 }, MON[lastMonth])); }
    const key = `${year}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const rec = dayMap.get(key);
    if (!rec) { el.append(svg('rect', { class: 'cell none', x, y, width: CELL, height: CELL })); continue; }
    const v = value(rec);
    const cls = mode === 'read' ? (rec.read === 'unread' ? 'fill-s1' : rec.read === 'changed' ? 'fill-s2' : 'fill-q0') : `fill-q${bin(v)}`;
    const a = svg('a', { href: `#/d/${key}`, 'aria-label': `${key}: ${v} ${label}${rec.read ? ', ' + READ_LABEL[rec.read] : ''}` },
      svg('rect', { class: `cell ${cls}`, x, y, width: CELL, height: CELL, stroke: key === today ? 'var(--s2)' : null, 'stroke-width': key === today ? 2 : null }));
    onTip(a, () => [h('div', { class: 'big' }, longDate(key)), tipRow(label, fmtNum(v)), ...topFamilies(rec.families, 3).map(([f, n]) => tipRow(f, n, famColor(f))),
      rec.read && rec.read !== 'read' ? h('div', { class: 'muted' }, READ_LABEL[rec.read]) : null]);
    el.append(a);
  }
  const legend = mode === 'read'
    ? h('div', { class: 'legend' }, h('span', { class: 'key' }, h('span', { class: 'sq fill-s1', style: 'background:var(--s1)' }), 'new to you'), h('span', { class: 'key' }, h('span', { class: 'sq', style: 'background:var(--s2)' }), 'changed since read'), h('span', { class: 'key' }, h('span', { class: 'sq bin-0' }), 'read'))
    : binLegend(cuts, label);
  return { el, legend };
}
function topFamilies(obj, n) { return Object.entries(obj || {}).sort((a, b) => b[1] - a[1]).slice(0, n); }

// Vertical columns, one series. Rounded 4px data-end, square at the baseline, ≤24px thick.
function columns(items, { height = 150, label = 'value', color = 'var(--s1)', tickEvery = null, href = null, onTipRows = null, yTicks = 3 } = {}) {
  const n = items.length;
  if (!n) return h('div', { class: 'empty' }, 'No data');
  const LEFT = 34, BOTTOM = 20, TOP = 8;
  // Drawn at a fixed logical width and scaled to the container, so a few bars still fill the card.
  const W = Math.max(1000, Math.min(1400, n * 8 + LEFT)), H = height;
  const plotW = W - LEFT - 6, plotH = H - TOP - BOTTOM;
  const slot = plotW / n, bw = Math.max(2, Math.min(24, slot - 2));
  const max = Math.max(1, ...items.map((i) => i.value));
  const nice = niceMax(max);
  const el = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, width: '100%', preserveAspectRatio: 'xMinYMid meet', role: 'img', 'aria-label': label });
  for (let t = 1; t <= yTicks; t++) {
    const v = (nice * t) / yTicks, y = TOP + plotH - (v / nice) * plotH;
    el.append(svg('line', { class: 'grid', x1: LEFT, x2: W - 6, y1: y, y2: y }), svg('text', { x: LEFT - 5, y: y + 4, 'text-anchor': 'end' }, fmtNum(Math.round(v))));
  }
  el.append(svg('line', { class: 'axis', x1: LEFT, x2: W - 6, y1: TOP + plotH, y2: TOP + plotH }));
  const every = tickEvery || Math.ceil(n / Math.max(1, Math.floor(plotW / 48)));
  items.forEach((it, i) => {
    const x = LEFT + i * slot + (slot - bw) / 2;
    const bh = (it.value / nice) * plotH, y = TOP + plotH - bh;
    const g = svg(it.href || href ? 'a' : 'g', { href: it.href || (href ? href(it) : null) });
    g.append(svg('rect', { class: 'hit', x: LEFT + i * slot, y: TOP, width: slot, height: plotH }));
    g.append(svg('path', { class: 'bar', d: roundTop(x, y, bw, bh), fill: it.color || color }));
    onTip(g, () => [h('div', { class: 'big' }, it.title || it.label), tipRow(label, fmtNum(it.value)), ...(onTipRows ? onTipRows(it) : [])]);
    el.append(g);
    if (i % every === 0 || (it.tick && every <= 2)) el.append(svg('text', { x: LEFT + i * slot + slot / 2, y: H - 5, 'text-anchor': 'middle' }, it.tick || it.label));
  });
  return el;
}
function roundTop(x, y, w, hgt) {
  const r = Math.min(4, w / 2, hgt);
  if (hgt <= 0) return `M${x},${y}h${w}v0h-${w}z`;
  return `M${x},${y + hgt} v-${hgt - r} q0,-${r} ${r},-${r} h${w - 2 * r} q${r},0 ${r},${r} v${hgt - r} z`;
}
function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / p;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nf * p;
}

// Stacked columns: categories × series. 2px surface gap between segments; legend always present.
function stackedColumns(cats, series, { height = 220, href = null, tickEvery = null } = {}) {
  const n = cats.length;
  const LEFT = 38, BOTTOM = 20, TOP = 8, W = Math.max(1000, Math.min(1400, n * 8 + LEFT)), H = height;
  const plotW = W - LEFT - 6, plotH = H - TOP - BOTTOM;
  const slot = plotW / n, bw = Math.max(3, Math.min(24, slot - 3));
  const totals = cats.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
  const nice = niceMax(Math.max(1, ...totals));
  const el = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, width: '100%', preserveAspectRatio: 'xMinYMid meet', role: 'img', 'aria-label': 'Events by source' });
  for (let t = 1; t <= 4; t++) {
    const v = (nice * t) / 4, y = TOP + plotH - (v / nice) * plotH;
    el.append(svg('line', { class: 'grid', x1: LEFT, x2: W - 6, y1: y, y2: y }), svg('text', { x: LEFT - 5, y: y + 4, 'text-anchor': 'end' }, fmtNum(Math.round(v))));
  }
  el.append(svg('line', { class: 'axis', x1: LEFT, x2: W - 6, y1: TOP + plotH, y2: TOP + plotH }));
  const every = tickEvery || Math.ceil(n / Math.max(1, Math.floor(plotW / 44)));
  cats.forEach((cat, i) => {
    const x = LEFT + i * slot + (slot - bw) / 2;
    const g = svg(href ? 'a' : 'g', { href: href ? href(cat) : null });
    g.append(svg('rect', { class: 'hit', x: LEFT + i * slot, y: TOP, width: slot, height: plotH }));
    let acc = 0;
    for (const s of series) {
      const v = s.values[i] || 0; if (!v) continue;
      const y0 = TOP + plotH - ((acc + v) / nice) * plotH, hgt = (v / nice) * plotH;
      g.append(svg('rect', { class: 'seg', x, y: y0, width: bw, height: Math.max(0, hgt - 2), fill: s.color }));
      acc += v;
    }
    onTip(g, () => [h('div', { class: 'big' }, cat), tipRow('total', fmtNum(totals[i])),
      ...series.map((s) => (s.values[i] ? tipRow(s.name, fmtNum(s.values[i]), s.color) : null)).filter(Boolean)]);
    el.append(g);
    if (i % every === 0) el.append(svg('text', { x: LEFT + i * slot + slot / 2, y: H - 5, 'text-anchor': 'middle' }, cat.length > 7 ? cat.slice(0, 7) : cat));
  });
  const legend = h('div', { class: 'legend' }, series.map((s) => h('span', { class: 'key' }, h('span', { class: 'sq', style: `background:${s.color}` }), s.name)));
  return { el, legend };
}

// Small inline sparkline (per-year columns) for list rows.
function sparkline(values, { width = 90, height = 18 } = {}) {
  const n = values.length; if (!n) return svg('svg', { width, height });
  const max = Math.max(1, ...values);
  const bw = Math.max(1, width / n - 1);
  const el = svg('svg', { class: 'spark', width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
  values.forEach((v, i) => { const bh = (v / max) * (height - 2); el.append(svg('rect', { x: i * (width / n), y: height - bh, width: bw, height: bh, fill: v ? 'var(--s1)' : 'var(--q0)', rx: 1 })); });
  return el;
}

// Horizontal bars in HTML: label · bar · value. One hue (these compare magnitudes of nominal items).
function hbars(items, { href = null, max = null, color = null } = {}) {
  const top = max || Math.max(1, ...items.map((i) => i.value));
  const el = h('div', { class: 'hbars' });
  for (const it of items) {
    const lbl = it.href || href ? h('a', { href: it.href || href(it), class: 'lbl', title: it.label }, it.label) : h('span', { class: 'lbl', title: it.label }, it.label);
    const fill = h('div', { class: 'fill', style: `width:${(100 * it.value) / top}%;${color || it.color ? `background:${it.color || color(it)}` : ''}` });
    el.append(lbl, h('div', { class: 'track' }, fill), h('span', { class: 'val' }, fmtNum(it.value)));
  }
  return el;
}

// ---- views ----------------------------------------------------------------------------------

function setView(...nodes) {
  const v = $('#view');
  replace(v, nodes);
  decorateLinks(v);
  v.classList.remove('loading');
  window.scrollTo(0, state.restoreY);
  tip.hide();
}
// The scroll position rides along in the history entry, so Back returns to the same place on the page.
let scrollTimer = null;
window.addEventListener('scroll', () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => { try { history.replaceState({ ...(history.state || {}), y: Math.round(scrollY) }, ''); } catch {} }, 200);
}, { passive: true });
// A view that rewrites its own address (filters, the orbit's week) keeps the entry's state.
const setHash = (hash) => history.replaceState(history.state, '', hash);
function setTitle(t) { document.title = t ? `${t} · Soul Dox` : 'Soul Dox'; }
function setNav(route) {
  for (const a of document.querySelectorAll('#nav a')) {
    const on = a.dataset.route === route;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    // the phone's menu scrolls sideways: keep the current item in view
    if (on && a.parentElement.scrollWidth > a.parentElement.clientWidth) a.parentElement.scrollLeft = Math.max(0, a.offsetLeft - a.parentElement.offsetLeft - 40);
  }
}
// prev/next are { id, kind } in reading order: a month's days, then its summary, then the next
// month; the year's summary after December. The label says where the step goes.
function pageLabel(p) {
  if (!p) return '';
  const key = p.id.slice(2);
  return p.kind === 'day' ? shortDate(key) : p.kind === 'month' ? `${monthName(key)} summary` : `${key} summary`;
}
function pnav(prev, next, title, sub, extra) {
  const arrow = (dir) => h('span', { class: 'arr', 'aria-hidden': 'true' }, dir === -1 ? '‹' : '›');
  const step = (p, dir) => h('a', { class: `step ${dir === -1 ? 'prev' : 'next'}`, href: p ? `#/${p.id}` : null, 'aria-disabled': p ? null : 'true',
    'aria-label': p ? `${dir === -1 ? 'Previous' : 'Next'}: ${pageLabel(p)}` : null, title: p ? `${dir === -1 ? 'Previous' : 'Next'}: ${pageLabel(p)} (${dir === -1 ? '←' : '→'})` : null },
    dir === -1 ? [arrow(-1), h('span', { class: 'lbl' }, p ? pageLabel(p) : 'start')] : [h('span', { class: 'lbl' }, p ? pageLabel(p) : 'end'), arrow(1)]);
  const unread = state.me?.user ? h('button', { type: 'button', class: 'step', title: 'Next page that is new to you or changed since you read it (n)', onclick: jumpUnread }, h('span', { class: 'rdot unread' }), 'next unread') : null;
  return h('div', { class: 'pnav' }, h('h1', null, title, sub ? h('span', { class: 'sub' }, sub) : null), extra,
    h('nav', { class: 'steps', 'aria-label': 'Reading order' }, step(prev, -1), unread, step(next, 1)));
}
function stateChip(st, kind) {
  if (!st || !st.exists) return h('span', { class: 'status todo' }, h('span', { class: 'ic' }, '○'), `no ${kind} summary yet`);
  if (st.stale) return h('span', { class: 'status stale', title: st.reasons.join('; ') }, h('span', { class: 'ic' }, '▲'), 'summary may be stale');
  return h('span', { class: 'status current', title: st.date ? `rolled up ${st.date}` : '' }, h('span', { class: 'ic' }, '✓'), 'summary current');
}
function peopleBars(people, limit = 12) {
  if (!people || !people.length) return h('div', { class: 'muted small' }, 'No dossier names found.');
  return hbars(people.slice(0, limit).map((p) => ({ label: p.name, value: p.mentions, href: `#/p/${p.slug}` })));
}
function familyBars(families, limit = 10) {
  const items = Object.entries(families || {}).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([f, n]) => ({ label: f, value: n, color: famColor(f) }));
  if (!items.length) return h('div', { class: 'muted small' }, 'No events.');
  return hbars(items);
}

// Overview --------------------------------------------------------------------------------

function viewOverview() {
  setNav('home'); setTitle('');
  const o = state.overview;
  const grid = h('div', { class: 'lifegrid' });
  const legendWrap = h('span', { class: 'legend' });
  const modes = { events: 'events', unread: 'unread days', changed: 'changed days' };
  let mode = o.reading ? store.get('gridMode', 'events') : 'events';
  const drawGrid = () => {
    const val = (m) => (mode === 'events' ? m.events : mode === 'unread' ? m.unread : m.changed);
    const { bin, cuts } = binner(o.years.flatMap((y) => y.months.map(val)));
    replace(grid, h('span'), MON.map((m) => h('span', { class: 'mh' }, m[0])), h('span', { class: 'mh yt' }));
    for (const y of o.years) {
      const byMonth = new Map(y.months.map((m) => [m.id, m]));
      grid.append(h('a', { class: 'y', href: `#/y/${y.id}` }, y.id));
      for (let m = 1; m <= 12; m++) {
        const id = `${y.id}-${pad2(m)}`, rec = byMonth.get(id);
        if (!rec) { grid.append(h('span', { class: 'cell none', title: `${monthName(id)}: no entries` })); continue; }
        const a = h('a', { class: `cell bin-${bin(val(rec))}`, href: `#/m/${id}`, 'aria-label': `${monthName(id)}: ${rec.days} days, ${rec.events} events` },
          rec.summary ? h('span', { class: `dot${rec.stale ? ' stale' : ''}` }) : null);
        onTip(a, () => [h('div', { class: 'big' }, monthName(id)), tipRow('days', rec.days), tipRow('events', fmtNum(rec.events)),
          o.reading ? tipRow('new to you', rec.unread) : null, o.reading && rec.changed ? tipRow('changed since read', rec.changed) : null,
          h('div', { class: 'muted' }, rec.summary ? (rec.stale ? 'monthly summary (may be stale)' : 'monthly summary ✓') : 'no monthly summary')]);
        grid.append(a);
      }
      grid.append(h('a', { class: 'yt', href: `#/y/${y.id}`, title: y.title || '' }, y.title ? h('b', null, y.title) : h('span', { class: 'muted' }, `${plural(y.days, 'day')}`), y.title ? h('span', { class: 'muted' }, ` · ${plural(y.days, 'day')}`) : null));
    }
    replace(legendWrap, binLegend(cuts, modes[mode]));
  };
  drawGrid();
  const modeSel = o.reading ? h('select', { 'aria-label': 'Color the grid by', onchange: (e) => { mode = e.target.value; store.set('gridMode', mode); drawGrid(); } },
    Object.entries(modes).map(([k, v]) => h('option', { value: k, selected: k === mode }, v))) : null;
  const today = todayStr().slice(5);
  const onThisDay = o.dates.filter((d) => d.slice(5) === today);
  const r = o.reading;

  setView(
    // Most of a day's lines are generated from the store; without it only what the day files hold is here
    o.storeEmpty ? h('div', { class: 'notable' }, h('div', null, 'The store has no generated lines yet, so days show only what their files hold. Run a kit command that reads the exports from the archive, such as ',
      h('code', null, 'node scripts/run-source.js --all'), '; the viewer picks the lines up by itself.')) : null,
    h('div', { class: 'hero-row' },
      h('div', null, h('div', { class: 'hero' }, fmtNum(o.totals.days), h('span', { class: 'muted', style: 'font-size:22px;font-weight:500' }, ' days')),
        h('div', { class: 'ink2' }, `recorded between ${shortDate(o.first)} and ${shortDate(o.last)}`)),
      h('div', { class: 'tiles' },
        tile('Events', fmtNum(o.totals.events), `${o.families.length} sources`),
        tile('People', o.totals.people, 'dossiers', '#/people'),
        tile('Summaries', `${o.totals.months} + ${o.totals.yearSummaries}`, 'monthly + yearly', '#/sources'),
        r ? tile('New to you', fmtNum(r.unreadDays), `days · ${fmtNum(r.unreadTotal - r.unreadDays)} other pages`, '#/new') : tile('Years', o.totals.years, `${o.years[0].id}–${o.years[o.years.length - 1].id}`),
        r ? tile('Changed since read', fmtNum(r.changedDays), `days · ${fmtNum(r.changedTotal - r.changedDays)} other pages`, '#/new') : null)),
    h('div', { class: 'card' },
      h('div', { class: 'chart-title' }, 'Every month of the record', modeSel, h('span', { class: 'spacer' }), legendWrap,
        h('span', { class: 'legend' }, h('span', { class: 'key' }, h('span', { class: 'sq bin-3', style: 'position:relative' }, h('span', { class: 'dot', style: 'position:absolute;left:50%;top:50%;width:5px;height:5px;margin:-2.5px 0 0 -2.5px;border-radius:50%;background:var(--surface)' })), 'has summary'))),
      grid,
      h('p', { class: 'muted small', style: 'margin:10px 0 0' }, 'Click a year or a month. A dot means the month has been rolled up into a summary.')),
    h('div', { class: 'cols-even section' },
      h('div', { class: 'card' }, h('h2', null, 'On this day'),
        onThisDay.length ? h('div', { class: 'chips' }, onThisDay.map((d) => h('a', { class: 'chip', href: `#/d/${d}` }, d.slice(0, 4)))) : h('div', { class: 'muted' }, `Nothing recorded on ${MON[+today.slice(0, 2) - 1]} ${+today.slice(3)} in any year.`)),
      h('div', { class: 'card' }, h('h2', null, 'Most mentioned'), peopleBars(o.people), h('p', { class: 'small', style: 'margin:8px 0 0' }, h('a', { href: '#/people' }, 'All people →'))),
      h('div', { class: 'card' }, h('h2', null, 'Where the record comes from'),
        hbars(o.families.slice(0, 10).map((f) => ({ label: f.name, value: f.total, color: famColor(f.name) }))),
        h('p', { class: 'small', style: 'margin:8px 0 0' }, h('a', { href: '#/sources' }, 'Sources over time →')))),
    h('p', { class: 'muted small', style: 'margin-top:16px' }, `Index built ${new Date(o.builtAt).toLocaleString()} in ${o.buildMs} ms; it refreshes itself when files or the store's generated lines change. `,
      h('a', { href: '#', onclick: async (e) => { e.preventDefault(); const r = await post('/api/reindex'); toast(`Reindexed ${r.days} days in ${r.buildMs} ms`); await loadOverview(); router(); } }, 'Reindex now')));
}
function tile(label, value, sub, href) {
  const t = h(href ? 'a' : 'div', { class: 'tile', href }, h('div', { class: 'label' }, label), h('div', { class: `value${typeof value === 'string' && /[a-z]{3}/i.test(value) && value.length > 12 ? ' words' : ''}` }, value), sub ? h('div', { class: 'sub' }, sub) : null);
  return t;
}

// Year ------------------------------------------------------------------------------------------

async function viewYear(y) {
  setNav('home');
  const d = await load(`/api/year/${y}`);
  setTitle(d.title ? `${y} — ${d.title}` : y);
  const dayMap = new Map(d.days.map((x) => [x.date, x]));
  const famNames = Object.entries(d.families).sort((a, b) => b[1] - a[1]).map(([f]) => f);
  const hasReads = d.days.some((x) => x.read);
  const sel = h('select', { 'aria-label': 'Color the heatmap by' }, h('option', { value: '' }, 'All events'),
    hasReads ? h('option', { value: '__read' }, 'Reading status') : null, famNames.map((f) => h('option', { value: f }, f)));
  const heatWrap = h('div', { class: 'scrollx' });
  const legendWrap = h('span');
  const drawHeat = () => {
    const f = sel.value;
    const { el, legend } = yearHeatmap(+y, dayMap, f === '__read' ? { mode: 'read' } : f ? { value: (r) => r.families[f] || 0, label: f } : {});
    heatWrap.replaceChildren(el); legendWrap.replaceChildren(legend);
  };
  sel.addEventListener('change', drawHeat); drawHeat();
  if (d.md) trackRead(`y/${y}`);

  const months = h('div', { class: 'monthchips' }, d.months.map((m) => h('a', { class: `monthchip${m.days ? '' : ' none'}`, href: m.days || m.summary ? `#/m/${m.id}` : null },
    h('div', { class: 'm' }, MONTHS[+m.id.slice(5) - 1], m.unread || m.changed ? h('span', { class: 'muted small', style: 'font-weight:400;margin-left:6px' }, m.changed ? h('span', { class: 'rdot changed' }) : h('span', { class: 'rdot unread' }), ` ${m.changed || m.unread}`) : null),
    h('div', { class: 's' }, m.days ? `${m.days}d · ${fmtNum(m.events)}` : 'no entries', m.summary ? h('span', { class: m.stale ? 'star' : '', title: m.stale ? 'summary may be stale' : 'summary' }, m.stale ? '▲' : '✓') : null))));

  setView(
    h('div', { class: 'crumbs' }, h('a', { href: '#/' }, 'Timeline'), ' › ', y),
    pnav(d.prev, d.next, y, d.title || `${plural(d.days.length, 'day')} recorded`),
    questionsSection(`y/${y}`),
    h('div', { class: 'tiles', style: 'margin-bottom:14px' },
      tile('Days with entries', d.days.length, `of ${isLeap(+y) ? 366 : 365}`),
      tile('Events', fmtNum(d.events), `${famNames.length} sources`),
      tile('Monthly summaries', d.months.filter((m) => m.summary).length, `${d.months.filter((m) => m.days).length} months with entries`),
      tile('Yearly summary', d.md ? 'yes' : 'not yet', d.state.exists ? (d.state.stale ? 'may be stale' : 'current') : '')),
    h('div', { class: 'card' },
      h('div', { class: 'chart-title' }, 'Every day of the year', sel, h('span', { class: 'spacer' }), legendWrap),
      heatWrap),
    h('div', { class: 'section' }, months),
    h('div', { class: 'cols section' },
      h('div', null,
        d.md ? h('div', { class: 'card' }, h('div', { class: 'row spread', style: 'margin-bottom:8px' }, h('span', { class: 'row' }, stateChip(d.state, 'yearly'), readChip(d.read, d.readAt, `y/${y}`)), h('span', { class: 'muted small' }, d.stamp ? `rolled up ${d.stamp.date}` : '')), quotable(`y/${y}`, renderMd(d.md, { year: y, skipTitle: true })))
          : h('div', { class: 'card empty' }, 'No yearly summary yet. The year is summarized once its months are rolled up.'),
        d.md ? commentsSection(`y/${y}`) : null,
        d.notable.length ? h('details', { class: 'card section plain' }, h('summary', null, `Notable days (${d.notable.length})`),
          h('div', { style: 'margin-top:8px' }, d.notable.map((n) => h('div', { class: 'mention' }, h('a', { class: 'd', href: `#/d/${n.date}` }, n.date), h('span', { class: 'p', html: mdInline(n.text) }))))) : null),
      h('div', { class: 'rail' },
        h('div', { class: 'card' }, h('h3', null, 'People this year'), peopleBars(d.people, 15)),
        h('div', { class: 'card' }, h('h3', null, 'Sources this year'), familyBars(d.families, 12)))));
  linkify($('#view'), { dates: false, people: true });
  state.keys = { prev: d.prev && `#/${d.prev.id}`, next: d.next && `#/${d.next.id}` };
  state.pageId = `y/${y}`;
}
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// Month -------------------------------------------------------------------------------------------

async function viewMonth(ym) {
  setNav('home');
  const d = await load(`/api/month/${ym}`);
  const y = ym.slice(0, 4), m = +ym.slice(5);
  setTitle(monthName(ym));
  const dayMap = new Map(d.days.map((x) => [x.date, x]));
  const notable = new Map(d.notable.map((n) => [n.date, n.text]));
  const { bin, cuts } = binner(d.days.map((x) => x.events));
  const cal = h('div', { class: 'cal' }, DOW.map((x) => h('div', { class: 'dow' }, x)));
  const first = new Date(+y, m - 1, 1), nDays = new Date(+y, m, 0).getDate(), today = todayStr();
  for (let i = 0; i < first.getDay(); i++) cal.append(h('span'));
  for (let dd = 1; dd <= nDays; dd++) {
    const key = `${ym}-${pad2(dd)}`, rec = dayMap.get(key);
    if (!rec) { cal.append(h('span', { class: `day none${key === today ? ' today' : ''}` }, h('span', { class: 'd' }, dd))); continue; }
    const a = h('a', { class: `day bin-${bin(rec.events)}${key === today ? ' today' : ''}`, href: `#/d/${key}`, 'aria-label': `${longDate(key)}: ${rec.events} events${rec.read ? ', ' + READ_LABEL[rec.read] : ''}` },
      h('span', { class: 'd' }, dd), h('span', { class: 'c' }, fmtNum(rec.events)), notable.has(key) ? h('span', { class: 'star', title: notable.get(key) }, '★') : null, readDot(rec.read));
    onTip(a, () => [h('div', { class: 'big' }, longDate(key)), notable.has(key) ? h('div', { html: mdInline(notable.get(key)) }) : null, tipRow('events', fmtNum(rec.events)),
      ...topFamilies(rec.families, 4).map(([f, n]) => tipRow(f, n, famColor(f))), rec.read && rec.read !== 'read' ? h('div', { class: 'muted' }, READ_LABEL[rec.read]) : null]);
    cal.append(a);
  }
  if (d.md) trackRead(`m/${ym}`);
  const hasReads = d.days.some((x) => x.read);
  setView(
    h('div', { class: 'crumbs' }, h('a', { href: '#/' }, 'Timeline'), ' › ', h('a', { href: `#/y/${y}` }, y), ' › ', MONTHS[m - 1]),
    pnav(d.prev, d.next, monthName(ym), `${plural(d.days.length, 'day')} · ${plural(d.events, 'event')}`),
    questionsSection(`m/${ym}`),
    h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'Days', h('span', { class: 'spacer' }), binLegend(cuts), h('span', { class: 'legend' }, h('span', { class: 'key' }, h('span', { class: 'star' }, '★'), 'notable day'),
      hasReads ? [h('span', { class: 'key' }, h('span', { class: 'rdot unread' }), 'new to you'), h('span', { class: 'key' }, h('span', { class: 'rdot changed' }), 'changed')] : null)), cal),
    h('div', { class: 'cols section' },
      h('div', null,
        d.md ? h('div', { class: 'card' }, h('div', { class: 'row spread', style: 'margin-bottom:8px' }, h('span', { class: 'row' }, stateChip(d.state, 'monthly'), readChip(d.read, d.readAt, `m/${ym}`)), h('span', { class: 'muted small' }, d.stamp ? `rolled up ${d.stamp.date}` : '')), quotable(`m/${ym}`, renderMd(d.md, { skipTitle: true })))
          : h('div', { class: 'card empty' }, d.days.length < 5 ? 'Too few days this month for a monthly summary; see the yearly summary.' : 'No monthly summary yet.'),
        d.md ? commentsSection(`m/${ym}`) : null),
      h('div', { class: 'rail' },
        h('div', { class: 'card' }, h('h3', null, 'People this month'), peopleBars(d.people, 15)),
        h('div', { class: 'card' }, h('h3', null, 'Sources this month'), familyBars(d.families, 12)),
        d.yearSummary ? h('div', { class: 'card small' }, h('a', { href: `#/y/${y}` }, `Read the ${y} summary →`)) : null)));
  state.keys = { prev: d.prev && `#/${d.prev.id}`, next: d.next && `#/${d.next.id}` };
  state.pageId = `m/${ym}`;
}

// Day -----------------------------------------------------------------------------------------------

// What was around a day that no source wrote down (the server's lib/context.js): a row of what stands out (a
// holiday, the weather where the owner lived, the moon, when they seem to have been up), which opens onto the
// rest: the sky as an astrologer would read it, sunrise and sunset, and the day's news from Wikipedia. It arrives
// after the page, and a day with nothing to show keeps no empty row.
function aroundDay(date) {
  const box = h('details', { class: 'around', hidden: true });
  api(`/api/context/${date}`).then((c) => {
    const chip = (icon, text, title) => h('span', { class: 'ctx', title: title || null }, icon ? h('span', { class: 'ico', 'aria-hidden': 'true' }, icon) : null, text);
    const row = [];
    for (const name of c.holidays) row.push(chip('🎉', name));
    for (const note of c.notes) row.push(chip('🕑', note));
    const w = c.weather, m = c.sky.moon, s = c.stats;
    if (w) row.push(chip(w.icon, [w.high && w.low ? `${w.high} / ${w.low}` : w.high || w.low, w.snow || w.rain || w.sky].filter(Boolean).join(' · '), `${c.place.name}: ${w.text}`));
    else if (c.place && c.place.away) row.push(chip('🧳', c.place.name));
    if (c.sky.season) row.push(chip('🌐', `${c.sky.season.name} ${c.sky.season.time}`));
    if (m.at) row.push(chip(m.icon, `${m.phase} ${m.time}`, m.eclipse || null));
    else row.push(chip(m.icon, `${Math.round(m.lit * 100)}%`, `${m.phase}, ${Math.round(m.lit * 100)}% lit`));
    if (m.eclipse) row.push(chip('🌘', m.eclipse));
    if (s && (s.up || s.down)) row.push(chip('⏰', [s.up ? `up ~${s.up}` : null, s.down ? `last seen ${s.down}` : null].filter(Boolean).join(' · '), `An estimate from the first and last things recorded: ${s.text}`));
    else if (s && s.fitSleep) row.push(chip('😴', `slept ${s.fitSleep}`, 'Google Fit'));
    const news = c.news ? c.news.sections.reduce((a, x) => a + x.items.filter((i) => i[0] === 1).length, 0) : 0;
    if (news) row.push(chip('📰', `${news} in the news`));
    if (!row.length) return;

    const line = (label, text) => (text ? h('div', { class: 'kv' }, h('span', { class: 'k' }, label), h('span', null, text)) : null);
    const panel = h('div', { class: 'aroundbody' },
      line('Where', c.place ? `${c.place.name}${c.place.away ? ' (away from home)' : ''}` : null),
      line('Weather', w ? `${w.text}${w.sunrise ? `; sunrise ${w.sunrise}, sunset ${w.sunset}` : ''}` : null),
      line('Moon', `${m.phase}${m.time ? ` at ${m.time}` : ''}, ${Math.round(m.lit * 100)}% lit, in ${m.sign}${m.eclipse ? `. ${m.eclipse}` : ''}`),
      line('Awake', s && s.text ? `${s.text}. An estimate: quiet means nothing was recorded, not sleep for certain.` : null),
      line('Astrology', [`sun in ${c.sky.sun.sign}`, c.sky.retrograde.length ? `${c.sky.retrograde.join(', ')} retrograde` : null,
        ...c.astrology.filter((x) => x !== 'Mercury retrograde'),
        c.sky.chart ? `birth chart: sun in ${c.sky.chart.sun}${c.sky.chart.moon ? `, moon in ${c.sky.chart.moon}` : ''}` : null].filter(Boolean).join('; ')),
      c.news ? h('div', { class: 'news' },
        h('h4', null, 'In the news ', h('a', { class: 'muted small', href: c.news.url, target: '_blank', rel: 'noopener' }, c.news.source)),
        c.news.sections.map((sec) => [sec.title ? h('h5', null, sec.title) : null,
          h('ul', null, sec.items.map(([depth, text]) => h('li', { class: `d${Math.min(depth, 3)}` }, text)))])) : null);
    replace(box, h('summary', null, row, h('span', { class: 'caret' }, '›')), panel);
    box.hidden = false;
  }).catch(() => {});
  return box;
}

async function viewDay(date) {
  setNav('home');
  const d = await load(`/api/day/${date}`);
  setTitle(date);
  const famOrder = [...state.famSlot.keys()];
  const groups = new Map();
  for (const e of d.events) { if (!groups.has(e.family)) groups.set(e.family, []); groups.get(e.family).push(e); }
  const fams = [...groups.keys()].sort((a, b) => (famOrder.indexOf(a) + 1 || 999) - (famOrder.indexOf(b) + 1 || 999) || groups.get(b).length - groups.get(a).length);

  const pageId = `d/${date}`;
  const body = quotable(pageId, h('div'));
  const filters = h('div', { class: 'chips', style: 'margin:10px 0' });
  // Comments on single lines sit under them, and ones on a line's records show as a count on its "raw" button
  // (and under the records, in the drawer). Both by the event's place in d.events, as the server found the line.
  const onLine = new Map(), onRecords = new Map();
  const folded = new Set();   // families the reader folded, kept so across redraws
  let section = null;         // the page's comments card, once made: it fetches the comments and calls place()
  const openCount = (map, e) => (map.get(d.events.indexOf(e)) || []).filter((c) => c.status === 'open').length;
  const openRaw = (e, focus = null) => {
    const i = d.events.indexOf(e);
    openSource(e, date, null, { pageId, focus, comments: onRecords.get(i) || [], reload: async () => { await section.reload(); return onRecords.get(i) || []; } });
  };
  // a change of filters moves comments between the lines and the page's own list (a hidden line's show there)
  const refilter = () => { store.set('hiddenFamilies', [...state.hidden]); if (section && section.comments) section.redraw(); else draw(); };
  const draw = () => {
    replace(filters,
      fams.map((f) => h('button', { type: 'button', class: `chip ${state.hidden.has(f) ? 'off' : 'on'}`, 'aria-pressed': !state.hidden.has(f), title: state.hidden.has(f) ? `Show ${f}` : `Hide ${f} on every day`,
        onclick: () => { state.hidden.has(f) ? state.hidden.delete(f) : state.hidden.add(f); refilter(); } },
        swatch(f), f, h('span', { class: 'n' }, groups.get(f).length))),
      state.hidden.size ? h('button', { type: 'button', class: 'chip', onclick: () => { state.hidden.clear(); refilter(); } }, 'show all') : null,
      h('span', { class: 'chips views' },
      h('button', { type: 'button', class: `chip ${state.showSources ? 'on' : ''}`, 'aria-pressed': state.showSources ? 'true' : 'false', title: 'Show the file each event cites, and whether its line is in the day file or generated', onclick: () => { state.showSources = !state.showSources; store.set('showSources', state.showSources); draw(); } }, 'citations'),
      h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', title: 'Show the day as markdown: its file with the generated lines merged in', onclick: (e) => { const r = $('#raw'); r.hidden = !r.hidden; e.currentTarget.classList.toggle('on', !r.hidden); e.currentTarget.setAttribute('aria-pressed', String(!r.hidden)); if (!r.hidden) r.scrollIntoView({ block: 'nearest' }); } }, 'markdown')));
    replace(body, fams.filter((f) => !state.hidden.has(f)).map((f) => {
      const list = h('ul', { class: 'events', style: `border-left-color:${famColor(f)}` }, groups.get(f).map((e) => {
        const i = d.events.indexOf(e);
        return renderEvent(e, date, { i, pageId, comments: onLine.get(i) || [], onRecords: openCount(onRecords, e), openRaw, changed: () => section && section.reload() });
      }));
      // folded, a family still says that lines in it carry comments
      const n = groups.get(f).reduce((a, e) => a + openCount(onLine, e) + openCount(onRecords, e), 0);
      return h('details', { class: 'fam', open: !folded.has(f), ontoggle: (ev) => { if (ev.currentTarget.open) folded.delete(f); else folded.add(f); } },
        h('summary', null, swatch(f, true), f, h('span', { class: 'n' }, groups.get(f).length), n ? h('span', { class: 'cnote' }, `${n} open comment${n === 1 ? '' : 's'}`) : null, h('span', { class: 'caret' }, '›')), list);
    }));
    linkify(body, { dates: true, people: true });
    decorateLinks(body);
    // the words a comment quotes, marked in its line
    for (const [i, list] of onLine) for (const c of list) if (c.status === 'open' && c.target.quote) markPassage(body.querySelector(`li[data-ev="${i}"] > .txt`), c);
    const hiddenN = fams.filter((f) => state.hidden.has(f)).reduce((a, f) => a + groups.get(f).length, 0);
    if (hiddenN) body.append(h('p', { class: 'muted small' }, `${hiddenN} events hidden by the filters above.`));
    if (!d.events.length) body.append(h('div', { class: 'empty' }, 'No events recorded.'));
  };
  draw();
  // Called with the page's comments each time they are read: -> the ids of the ones shown with their line or
  // record instead of in the page's own list
  const place = (comments) => {
    onLine.clear(); onRecords.clear();
    const elsewhere = new Set();
    for (const c of [...comments].reverse()) {   // oldest first under a line
      const w = c.where;
      if (!w || w.gone) continue;
      const i = d.events[w.event] && d.events[w.event].line === w.line ? w.event : d.events.findIndex((e) => e.line === w.line);
      if (i < 0 || state.hidden.has(d.events[i].family)) continue;
      const map = c.target.record ? onRecords : onLine;
      (map.get(i) || map.set(i, []).get(i)).push(c);
      elsewhere.add(c.id);
    }
    draw();
    return elsewhere;
  };
  // #/d/2019-06-09?c=<id>: the comment where it sits, or the drawer open on its record
  const show = (c) => {
    const i = [...onRecords].find(([, list]) => list.includes(c));
    if (i) return openRaw(d.events[i[0]], c.id);
    flashComment(c.id);
  };
  section = commentsSection(pageId, { place, show, placedNote: (n) => `${n} more on single lines and records above.` });

  // The day as markdown. Most lines are generated from the store; the day file holds what someone wrote or gave
  // a summary. The generated ones are set back in grey, so what's in the file stands out.
  const gen = new Set(d.generated || []);
  const rawView = h('div', { id: 'raw', hidden: true, style: 'margin-top:12px' },
    h('p', { class: 'muted small', style: 'margin:0 0 6px' },
      !d.file ? 'This day has no file of its own: every line is generated from the store.'
        : gen.size ? ['In grey, the lines generated from the store; the rest is what ', h('span', { class: 'src' }, `timeline/daily/${date}.md`), ' holds.']
          : ['Every line is in ', h('span', { class: 'src' }, `timeline/daily/${date}.md`), '.']),
    h('pre', null, d.md.split('\n').map((line, i) => [gen.has(i) ? h('span', { class: 'gen' }, line) : line, '\n'])));

  const y = date.slice(0, 4), ym = date.slice(0, 7);
  trackRead(`d/${date}`);
  setView(
    h('div', { class: 'crumbs' }, h('a', { href: '#/' }, 'Timeline'), ' › ', h('a', { href: `#/y/${y}` }, y), ' › ', h('a', { href: `#/m/${ym}` }, MONTHS[+ym.slice(5) - 1]), ' › ', date.slice(8), ' ', readChip(d.read, d.readAt, `d/${date}`)),
    pnav(d.prev, d.next, longDate(date), `${plural(d.events.length, 'event')}${d.people.length ? ` · ${d.people.length} people` : ''}`),
    questionsSection(`d/${date}`),
    d.notable ? h('div', { class: 'notable' }, h('span', { class: 'star' }, '★'), h('div', null, h('span', { html: mdInline(d.notable) }), h('span', { class: 'muted small' }, ` — from the `, h('a', { href: `#/m/${ym}` }, 'monthly summary')))) : null,
    d.summary ? quotable(pageId, h('div', { class: 'card daysum' }, renderMd(d.summary))) : null,
    aroundDay(date),
    h('div', { class: 'cols' },
      h('div', null,
        photosSection(date),
        filters,
        h('div', { class: 'card' }, body,
          d.notes ? quotable(pageId, h('div', { class: 'section daynotes' }, renderMd(d.notes))) : null,
          rawView),
        section),
      h('div', { class: 'rail' },
        d.people.length ? h('div', { class: 'card' }, h('h3', null, 'People'), h('div', { class: 'chips' }, d.people.map((p) => h('a', { class: 'chip', href: `#/p/${p.slug}`, title: `${p.mentions} mention${p.mentions === 1 ? '' : 's'}` }, p.name, h('span', { class: 'n' }, p.mentions))))) : null,
        d.sameDay.length ? h('div', { class: 'card' }, h('h3', null, `${MONTHS[+date.slice(5, 7) - 1]} ${+date.slice(8)} in other years`), h('div', { class: 'chips' }, d.sameDay.map((x) => h('a', { class: 'chip', href: `#/d/${x}` }, x.slice(0, 4))))) : null,
        h('div', { class: 'card small ink2 keys' },
          h('div', null, h('span', { class: 'kbd' }, '←'), ' ', h('span', { class: 'kbd' }, '→'), ' previous and next in reading order'),
          state.me?.user ? h('div', null, h('span', { class: 'kbd' }, 'n'), ' next unread or changed page') : null,
          h('div', null, h('span', { class: 'kbd' }, '/'), ' search')))));
  state.keys = { prev: d.prev && `#/${d.prev.id}`, next: d.next && `#/${d.next.id}` };
  state.pageId = `d/${date}`;
}

// ---- photos from Immich ----------------------------------------------------------------------------------------
// What Immich holds from the day, sorted by time. AI outputs and other library folders (saved art, training
// images) are hidden until their chip is turned on; the choice is remembered.

const PHOTO_KINDS = [['photo', 'photos'], ['ai', 'AI'], ['library', 'library']];
function photosSection(date) {
  const wrap = h('div', { class: 'card photos', hidden: true });
  const shown = new Set(store.get('photoKinds', ['photo']));
  let all = false;
  api(`/api/photos/day/${date}`).then((r) => {
    if (!r.configured || !r.items.length || state.pageId !== `d/${date}`) return;
    const count = (k) => r.items.filter((p) => p.kind === k).length;
    const draw = () => {
      const items = r.items.filter((p) => shown.has(p.kind));
      const clip = !all && items.length > 12;   // about three rows until "show all"
      replace(wrap,
        h('div', { class: 'row', style: 'gap:6px;align-items:center;margin-bottom:8px' },
          h('h3', { style: 'margin:0 8px 0 0;font-size:15px' }, 'Photos'),
          PHOTO_KINDS.filter(([k]) => count(k)).map(([k, label]) => h('button', { type: 'button', class: `chip ${shown.has(k) ? 'on' : 'off'}`, 'aria-pressed': shown.has(k),
            onclick: () => { shown.has(k) ? shown.delete(k) : shown.add(k); store.set('photoKinds', [...shown]); draw(); } }, label, h('span', { class: 'n' }, count(k))))),
        items.length ? h('div', { class: `pgrid${clip ? ' clip' : ''}` }, items.map((p, i) => h('button', { type: 'button', class: 'pthumb', title: [p.time, p.people.join(', '), p.caption].filter(Boolean).join(' · '), onclick: () => lightbox(items, i, r.web) },
          h('img', { src: `/api/photos/thumb/${p.id}`, alt: p.caption || p.name, loading: 'lazy' }),
          p.duration ? h('span', { class: 'dur' }, '▶ ', p.duration) : null))) : h('p', { class: 'muted small', style: 'margin:0' }, 'All hidden by the chips above.'),
        clip ? h('button', { type: 'button', class: 'chip', style: 'margin-top:8px', onclick: () => { all = true; draw(); } }, `show all ${items.length}`) : null);
    };
    draw();
    wrap.hidden = false;
  }).catch(() => {});
  return wrap;
}

// A photo at a time, with what's known about it. Items without details (tag pages list bare assets) fetch them
// when shown. Each tag chip links to its tag page, and its × takes the tag off this photo. `opts.onUntag(tag, id)`
// hears about removals; `opts.selected`/`opts.toggle` add a select button (tag pages).
const tagHref = (t) => `#/tag?t=${encodeURIComponent(t)}`;
async function untagPhotos(tag, ids) {
  const r = await post('/api/photos/untag', { tag, ids });
  toast(`Took “${tag}” off ${plural(r.removed, 'photo')}`);
  return r;
}
// DeviantArt: the Post/DeviantArt tag puts a photo in line for immich_deviantart.py (on the Immich machine, every
// ten minutes), which sends it to Sta.sh unless it's already in the gallery and swaps the tag for Posted/DeviantArt/….
const DA_POST = 'Post/DeviantArt';
function daState(tags) {
  const t = (tags || []).map((x) => x.toLowerCase());
  if (t.includes('posted/deviantart/stash')) return 'in Sta.sh';
  if (t.includes('posted/deviantart/already-there')) return 'on DeviantArt';
  if (t.some((x) => x === 'post/deviantart' || x === 'post/deviantart/anyway')) return 'queued';
  if (t.includes('posted/deviantart/maybe-there')) return 'maybe on DeviantArt';
  return null;
}
async function postToDA(ids) {
  const r = await post('/api/photos/addtag', { tag: DA_POST, ids });
  toast(`${plural(r.tagged, 'photo')} queued; ${r.tagged === 1 ? 'it goes' : 'they go'} to Sta.sh within ten minutes`);
  return r;
}
function lightbox(items, i, web, opts = {}) {
  const box = h('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true' });
  const close = () => { box.remove(); document.removeEventListener('keydown', key, true); window.removeEventListener('hashchange', close); document.body.style.overflow = ''; };
  const go = (d) => { i = (i + d + items.length) % items.length; draw(); };
  const key = (e) => {
    if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'x' && opts.toggle) { opts.toggle(items[i].id); draw(); } else return;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  const draw = () => {
    const p = items[i];
    if (!p.people && !p.loading) {
      p.loading = true;
      api(`/api/photos/asset/${p.id}`).then((d) => { Object.assign(p, d); if (box.isConnected && items[i] === p) draw(); }).catch(() => {}).finally(() => { p.loading = false; });
    }
    const field = (label, ...v) => (v.flat().filter(Boolean).length ? h('div', { class: 'lf' }, h('span', { class: 'muted' }, label), h('span', null, ...v)) : null);
    const list = (x) => (x || []).join(', ');
    const tagChip = (t) => h('span', { class: 'chip small tagchip' }, h('a', { href: tagHref(t) }, t),
      h('button', { type: 'button', class: 'x', title: `Take “${t}” off this photo`, 'aria-label': `Remove tag ${t}`, onclick: async (e) => {
        e.currentTarget.disabled = true;
        try { await untagPhotos(t, [p.id]); p.tags = p.tags.filter((x) => x !== t); opts.onUntag?.(t, p.id); } catch (err) { toast(err.message); }
        if (box.isConnected) draw();
      } }, '×'));
    const sel = opts.toggle ? opts.selected(p.id) : false;
    replace(box,
      h('div', { class: 'lbimg', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
        h('img', { src: `/api/photos/thumb/${p.id}?size=preview`, alt: p.caption || p.name || '' }),
        items.length > 1 ? h('button', { type: 'button', class: 'lbnav prev', 'aria-label': 'Previous', onclick: () => go(-1) }, '‹') : null,
        items.length > 1 ? h('button', { type: 'button', class: 'lbnav next', 'aria-label': 'Next', onclick: () => go(1) }, '›') : null),
      h('div', { class: 'lbinfo' },
        h('div', { class: 'lbhead' },
          h('b', null, p.date && opts.showDate ? h('a', { href: `#/d/${p.date}` }, `${shortDate(p.date)} ${p.time || ''}`) : p.time || ''),
          h('span', { class: 'muted small lbname' }, p.name),
          h('span', { class: 'muted small' }, `${i + 1} / ${items.length}`),
          state.me?.deviantart && p.people && p.type !== 'VIDEO' ? (daState(p.tags) && daState(p.tags) !== 'maybe on DeviantArt'
            ? h('span', { class: 'chip small', title: 'DeviantArt' }, `DA: ${daState(p.tags)}`)
            : h('button', { type: 'button', class: 'chip', title: 'Send to Sta.sh (DeviantArt drafts); skipped if it’s already in the gallery', onclick: async (e) => {
              e.currentTarget.disabled = true;
              try { await postToDA([p.id]); p.tags = [...p.tags, DA_POST]; } catch (err) { toast(err.message); }
              if (box.isConnected) draw();
            } }, 'Post to DA')) : null,
          opts.toggle ? h('button', { type: 'button', class: `chip ${sel ? 'on' : ''}`, title: 'Select (x)', onclick: () => { opts.toggle(p.id); draw(); } }, sel ? '✓ selected' : 'select') : null,
          h('button', { type: 'button', class: 'chip', onclick: close, 'aria-label': 'Close' }, '✕')),
        !p.people ? h('p', { class: 'muted small', style: 'margin:6px 0' }, 'Loading…') : [
          p.caption ? h('p', { style: 'margin:6px 0' }, p.caption) : null,
          p.description && p.description !== p.prompt && p.description !== p.caption ? h('p', { class: 'ink2', style: 'margin:6px 0;white-space:pre-wrap' }, p.description) : null,
          field('From', list(p.from)), field('Source', list(p.source)),
          field('People', list(p.people)), field('Characters', list(p.characters)),
          p.duration ? field('Video', p.duration) : null,
          p.prompt ? h('details', { class: 'plain small' }, h('summary', null, 'prompt'), h('div', { style: 'white-space:pre-wrap;overflow-wrap:anywhere' }, p.prompt)) : null,
          p.tags.length ? h('div', { class: 'chips', style: 'margin-top:6px' }, p.tags.map(tagChip)) : null],
        h('div', { style: 'margin-top:8px' }, h('a', { href: `${web}/photos/${p.id}`, target: '_blank', rel: 'noopener' }, p.duration ? 'Play in Immich ↗' : 'Open in Immich ↗'))));
  };
  draw();
  document.addEventListener('keydown', key, true);
  window.addEventListener('hashchange', close);
  document.body.style.overflow = 'hidden';
  document.body.append(box);
}

// ---- tag pages --------------------------------------------------------------------------------------------------
// #/tags lists Immich's tags with how many photos carry each; #/tag?t=<tag> shows those photos to weed out the ones
// the tagger got wrong: tap to select (shift-click selects a run), the corner button opens the photo, and the bar at
// the bottom takes the tag off everything selected.

const TAG_GROUPS = [['all', 'All', () => true], ['general', 'General', (t) => !/[/:]/.test(t) && t !== 'AI'], ['character', 'Characters', (t) => t.startsWith('Character/')],
  ['ai', 'AI', (t) => t === 'AI' || t.startsWith('AI/')], ['rating', 'Ratings', (t) => t.startsWith('rating:')],
  ['from', 'From / Source', (t) => /^(From|Source)\//.test(t)], ['other', 'Other', (t) => /\//.test(t) && !/^(Character|AI|From|Source)\//.test(t)]];
async function viewTags(params) {
  setNav('tags'); setTitle('Tags');
  const r = await load('/api/photos/tags');
  if (!r.configured) return setView(h('h1', null, 'Tags'), h('div', { class: 'empty' }, 'Immich isn’t set up for the viewer (IMMICH_URL and IMMICH_API_KEY in the archive’s .env).'));
  let group = params.get('g') || store.get('tagGroup', 'general'), q = params.get('q') || '';
  const input = h('input', { type: 'search', class: 'tagq', placeholder: 'Filter tags…', value: q, 'aria-label': 'Filter tags', autocapitalize: 'off' });
  const chips = h('div', { class: 'chips' });
  const out = h('div', { class: 'taglist' });
  const LIMIT = 400;
  const draw = () => {
    const test = TAG_GROUPS.find((g) => g[0] === group)?.[2] || (() => true);
    const ql = q.trim().toLowerCase();
    const list = r.tags.filter((t) => test(t.value) && (!ql || t.value.toLowerCase().includes(ql)))
      .sort((a, b) => (b.n ?? -1) - (a.n ?? -1) || a.value.localeCompare(b.value));
    replace(chips, TAG_GROUPS.map(([k, label]) => h('button', { type: 'button', class: `chip ${k === group ? 'on' : ''}`, onclick: () => { group = k; store.set('tagGroup', k); draw(); } }, label)));
    replace(out, list.slice(0, LIMIT).map((t) => h('a', { class: 'chip', href: tagHref(t.value) }, t.value, t.n !== null ? h('span', { class: 'n' }, fmtNum(t.n)) : null)),
      list.length > LIMIT ? h('p', { class: 'muted small' }, `${fmtNum(list.length - LIMIT)} more; filter to narrow it down.`) : null,
      !list.length ? h('p', { class: 'muted' }, 'No tags match.') : null);
  };
  input.addEventListener('input', () => { q = input.value; setHash(`#/tags${q ? `?q=${encodeURIComponent(q)}` : ''}`); draw(); });
  draw();
  setView(h('div', { class: 'pnav' }, h('h1', null, 'Tags', h('span', { class: 'sub' }, `${fmtNum(r.tags.length)} in Immich`))),
    r.counting ? h('p', { class: 'muted small' }, 'Counting the photos under each tag (a couple of minutes); reload for the numbers.') : null,
    h('div', { class: 'row', style: 'gap:8px;margin:6px 0 10px' }, input, chips),
    h('div', { class: 'card' }, out));
  input.focus();
}

async function viewTag(tag) {
  setNav('tags'); setTitle(tag);
  const first = await load(`/api/photos/tag?value=${encodeURIComponent(tag)}&page=1`);
  const items = [...first.items];
  let next = first.nextPage, total = first.total, last = -1, busy = false, confirming = false;
  const sel = new Set();
  const grid = h('div', { class: 'pgrid big' });
  const sub = h('span', { class: 'sub' });
  const bar = h('div', { class: 'selbar', hidden: true });
  const more = h('div', { class: 'muted small', style: 'margin-top:10px;text-align:center' });
  const selected = (id) => sel.has(id);
  const toggle = (id, on = !sel.has(id)) => { on ? sel.add(id) : sel.delete(id); const el = grid.querySelector(`[data-id="${id}"]`); if (el) el.classList.toggle('sel', on); drawBar(); };
  const drop = (ids) => {
    for (const id of ids) { sel.delete(id); const k = items.findIndex((p) => p.id === id); if (k >= 0) items.splice(k, 1); grid.querySelector(`[data-id="${id}"]`)?.remove(); }
    if (total !== null) total = Math.max(0, total - ids.length);
    drawHead(); drawBar();
  };
  const open = (p) => lightbox(items, items.indexOf(p), first.web, { showDate: true, selected, toggle, onUntag: (t, id) => { if (t === tag) drop([id]); } });
  const tile = (p) => h('div', { class: 'pthumb', role: 'button', tabindex: 0, 'aria-pressed': 'false', dataset: { id: p.id }, title: `${p.date} ${p.time} · ${p.name}`,
    onclick: (e) => {
      const k = items.indexOf(p);
      if (e.shiftKey && last >= 0) { const [a, b] = [Math.min(last, k), Math.max(last, k)]; const on = !sel.has(p.id); for (const x of items.slice(a, b + 1)) toggle(x.id, on); }
      else toggle(p.id);
      last = k;
    },
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(p.id); } } },
    h('img', { src: `/api/photos/thumb/${p.id}`, alt: p.name, loading: 'lazy' }),
    p.duration ? h('span', { class: 'dur' }, '▶ ', p.duration) : null,
    h('span', { class: 'check', 'aria-hidden': 'true' }, '✓'),
    h('button', { type: 'button', class: 'zoom', title: 'Open', 'aria-label': 'Open photo', onclick: (e) => { e.stopPropagation(); open(p); } }, '⤢'));
  const drawHead = () => { sub.textContent = total !== null ? `${plural(total, 'photo')}` : ''; };
  const drawBar = () => {
    bar.hidden = !sel.size;
    if (!sel.size) confirming = false;
    replace(bar,
      h('span', null, `${fmtNum(sel.size)} selected`),
      h('button', { type: 'button', class: 'chip', onclick: () => { for (const id of [...sel]) toggle(id, false); } }, 'clear'),
      h('span', { style: 'flex:1' }),
      !state.me?.deviantart ? null : h('button', { type: 'button', class: 'chip', disabled: busy, title: 'Send the selected photos to Sta.sh (DeviantArt drafts); ones already in the gallery are skipped', onclick: async () => {
        busy = true; drawBar();
        try { await postToDA([...sel]); for (const id of [...sel]) toggle(id, false); } catch (err) { toast(err.message); }
        busy = false; drawBar();
      } }, 'Post to DA'),
      h('button', { type: 'button', class: `danger${confirming ? ' armed' : ''}`, disabled: busy, onclick: async () => {
        if (!confirming) { confirming = true; return drawBar(); }
        busy = true; drawBar();
        const ids = [...sel];
        try { await untagPhotos(tag, ids); drop(ids); } catch (err) { toast(err.message); }
        busy = false; confirming = false; drawBar();
      } }, busy ? 'Removing…' : confirming ? `Yes, take “${tag}” off ${plural(sel.size, 'photo')}` : `Remove “${tag}”`));
  };
  const loadMore = async () => {
    if (!next || busy) return;
    busy = true; more.textContent = 'Loading…';
    try {
      const r = await api(`/api/photos/tag?value=${encodeURIComponent(tag)}&page=${next}`);
      const fresh = r.items.filter((p) => !items.some((x) => x.id === p.id));
      items.push(...fresh); append(grid, fresh.map(tile)); next = r.nextPage;
    } catch (err) { toast(err.message); }
    busy = false; more.textContent = next ? '' : items.length ? 'That’s all of them.' : '';
  };
  append(grid, items.map(tile));
  drawHead(); drawBar();
  more.textContent = next ? '' : items.length ? 'That’s all of them.' : 'No photos carry this tag.';
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) loadMore(); }, { rootMargin: '600px' });
  io.observe(more);
  window.addEventListener('hashchange', () => io.disconnect(), { once: true });
  setView(h('div', { class: 'crumbs' }, h('a', { href: '#/tags' }, 'Tags'), ' › ', tag),
    h('div', { class: 'pnav' }, h('h1', null, tag, sub)),
    h('p', { class: 'muted small', style: 'margin:0 0 10px' }, 'Tap photos to select them (shift-click selects a run), ⤢ opens one. The tag comes off in Immich and stays off when the tagger runs again.'),
    grid, more, bar);
}

// x (on a day page): { i: the event's place in the day, pageId, comments: the ones on this line, onRecords: how
// many open ones its records have, openRaw(e), changed() after a comment was added or its status changed }
function renderEvent(e, date, x = {}) {
  const multi = e.text.includes('\n');
  const txt = h('div', { class: `txt${multi ? ' block' : ''}`, html: multi ? mdBlock(e.text) : mdInline(e.text) });
  for (const a of txt.querySelectorAll('a[href^="http"]')) { a.target = '_blank'; a.rel = 'noopener'; }
  const n = x.onRecords || 0;
  const raw = e.source ? h('button', { type: 'button', class: 'rawbtn', title: `Show the raw records behind this event${n ? ` (${n} open comment${n === 1 ? '' : 's'} on them)` : ''}\n${e.source}`,
    'aria-label': `Raw records behind this event${n ? `, ${n} open comment${n === 1 ? '' : 's'} on them` : ''}`, onclick: () => (x.openRaw ? x.openRaw(e) : openSource(e, date)) },
    'raw', n ? h('span', { class: 'cdot' }, n) : null) : null;
  // comments on this line: the open ones under it, the resolved ones folded away
  const under = h('div', { class: 'lcomments' });
  const mine = x.comments || [];
  const row = (c) => commentRow(c, x.changed, { about: 'quote', onQuote: showPassage });
  const done = mine.filter((c) => c.status !== 'open');
  append(under, [mine.filter((c) => c.status === 'open').map(row),
    done.length ? h('details', { class: 'plain' }, h('summary', null, `${done.length} resolved comment${done.length === 1 ? '' : 's'} on this line`), done.map(row)) : null]);
  const target = { line: { text: e.line, origin: e.origin } };
  const comment = x.pageId && e.line ? h('button', { type: 'button', class: 'cbtn', title: 'Comment on this line', 'aria-label': 'Comment on this line',
    onclick: (ev) => inlineComment({ pageId: x.pageId, target, what: 'this line', into: under, opener: ev.currentTarget, done: (saved) => { if (saved && x.changed) x.changed(); } }) }, 'comment') : null;
  // With citations on: the file the event cites, and where the line itself is kept. Most lines are generated from
  // the store (by the plugin named); the day file holds the ones someone wrote or gave a summary.
  const kept = e.generated
    ? h('span', { class: 'kept', title: `This line is generated from the store${e.origin ? ` (run-source.js ${e.origin})` : ''}; timeline/daily/${date}.md doesn't hold it` }, e.origin ? `generated by ${e.origin}` : 'generated')
    : h('span', { class: 'kept', title: `This line is written in timeline/daily/${date}.md` }, 'in the day file');
  return h('li', { dataset: x.pageId ? { ev: x.i, line: e.line || '', origin: e.origin || '' } : null },
    e.sub ? h('span', { class: 'sub' }, e.sub) : null, txt, raw, comment,
    state.showSources ? h('span', { class: 'srcline' }, e.source ? h('span', { class: 'src', title: e.source }, e.source) : null, kept) : null,
    under);
}

// ---- raw source drawer ---------------------------------------------------------------------------------------
// Asks the server for the records in the cited raw file that fall on the day, and highlights the one
// that best matches the event's text.

const drawer = {
  el: null, open: false,
  show(...parts) {
    this.el = this.el || $('#drawer');
    replace(this.el, parts);
    if (!this.open) {
      this.from = document.activeElement;
      // the drawer gets a history entry of its own, so the browser's Back closes it instead of leaving the page
      if (!(history.state && history.state.drawer)) { try { history.pushState({ ...(history.state || {}), drawer: true }, ''); } catch { /* no history */ } }
    }
    this.el.hidden = false; $('#drawer-backdrop').hidden = false; this.open = true;
    document.body.style.overflow = 'hidden';
    if (!this.el.contains(document.activeElement)) this.el.querySelector('.dhead button')?.focus({ preventScroll: true });
  },
  close() {
    if (!this.open) return;
    this.el.hidden = true; $('#drawer-backdrop').hidden = true; this.open = false; document.body.style.overflow = '';
    if (this.from && this.from.isConnected) this.from.focus({ preventScroll: true });
    this.from = null;
    // closed by its button, Escape or the backdrop: step back over its history entry (not after following a link
    // out of it, when the entry in front is the new page's)
    if (history.state && history.state.drawer) { try { history.back(); } catch { /* no history */ } }
  },
};
window.addEventListener('popstate', () => { if (drawer.open) drawer.close(); });
function words(s) { return new Set((s || '').toLowerCase().match(/[a-z0-9']{4,}/g) || []); }

// x (from a day page): { pageId, comments: the ones on this line's records, focus: one of them to open on,
// reload() -> those comments read again, after one was added or changed; again: { top } when this is such a
// re-read, to come back to where the drawer was scrolled }
async function openSource(e, date, id = null, x = {}) {
  const head = (title, sub, extra) => h('div', { class: 'dhead' }, h('div', { style: 'flex:1;min-width:0' }, h('h2', null, title), sub ? h('div', { class: 'path' }, sub) : null, extra), h('button', { type: 'button', onclick: () => drawer.close(), 'aria-label': 'Close' }, '✕'));
  if (!x.again) drawer.show(head('Loading…', e.source), h('div', { class: 'dbody muted' }, 'Reading the raw file…'));
  const about = id ? [] : x.comments || [];   // (a conversation clicked open shows other records than the line's)
  let r;
  try { r = await api(`/api/source?src=${encodeURIComponent(e.source)}&date=${date}&label=${encodeURIComponent(e.label || '')}${id ? `&id=${encodeURIComponent(id)}` : ''}${about.length ? `&c=${encodeURIComponent(about.map((c) => c.id).join(','))}` : ''}`); }
  catch (err) { return drawer.show(head('Could not read source', e.source), h('div', { class: 'dbody' }, h('p', { class: 'muted' }, err.message))); }
  if (r.error) return drawer.show(head('Could not read source', e.source), h('div', { class: 'dbody' }, h('p', { class: 'muted' }, r.error)));
  const body = h('div', { class: 'dbody' });
  const sizeNote = r.size ? ` · ${r.size > 1e9 ? (r.size / 1e9).toFixed(1) + ' GB' : r.size > 1e6 ? (r.size / 1e6).toFixed(1) + ' MB' : Math.round(r.size / 1e3) + ' KB'}` : '';
  const top = head(r.title || r.file, `${r.file}${sizeNote}`, r.note ? h('div', { class: 'small ink2', style: 'margin-top:4px' }, r.note) : null);
  if (r.building) {
    body.append(h('p', { class: 'muted' }, 'The index is being built; this page will refresh itself.'), h('div', { class: 'prog' }, h('div', { style: `width:${Math.round((r.progress || 0) * 100)}%` })));
    drawer.show(top, body);
    setTimeout(() => { if (drawer.open) openSource(e, date, id, x); }, 4000);
    return;
  }
  if (!r.records.length) body.append(h('p', { class: 'muted' }, r.exists ? 'No records in this file fall on that day.' : 'The file is not on this machine.'));
  // Comments on records, each under the record the server found it to be about now; the ones whose record isn't
  // among these come first, with how the record began when the comment was left
  const again = async () => { const top = body.scrollTop; openSource(e, date, id, { ...x, comments: await x.reload(), focus: null, again: { top } }); };
  const where = new Map((r.comments || []).map((w) => [w.id, w.record]));
  const lost = about.filter((c) => where.get(c.id) == null);
  if (lost.length) body.append(h('div', { class: 'lcomments lost' }, h('div', { class: 'cabout' }, lost.length === 1 ? 'A comment on a record that isn’t found in the current exports:' : 'Comments on records that aren’t found in the current exports:'),
    lost.map((c) => commentRow(c, again, { about: 'record' }))));
  // Best match: the record sharing the most words with the event text.
  const ew = words(e.text);
  let best = -1, bestN = 1;
  r.records.forEach((rec, i) => { let n = 0; for (const w of words(rec.text)) if (ew.has(w)) n++; if (n > bestN) { bestN = n; best = i; } });
  let section = null;
  r.records.forEach((rec, i) => {
    if (rec.section && rec.section !== section) { section = rec.section; body.append(h('div', { class: 'section' }, section)); }
    body.append(renderRecord(rec, e, date, i === best, r, x.pageId && x.reload && rec.ref ? { pageId: x.pageId, comments: about.filter((c) => where.get(c.id) === i), changed: again } : null));
  });
  if (r.truncated) body.append(h('p', { class: 'muted small' }, `Showing the first ${r.records.length} of ${r.total} records.`));
  drawer.show(top, body);
  if (x.again) body.scrollTop = x.again.top;
  else if (x.focus && body.querySelector(`#c-${CSS.escape(x.focus)}`)) flashComment(x.focus, body);
  else if (best >= 0) body.querySelector('.rec.hit')?.scrollIntoView({ block: 'center' });
}

// y (a record that can be commented on): { pageId, comments: the ones on it, changed() }
function renderRecord(rec, e, date, hit, r, y = null) {
  const meta = Object.entries(rec.meta || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  const long = (rec.text || '').length > 600 && !r.whole;
  const t = h('div', { class: `t${long ? ' clamp' : ''}`, onclick: long ? (ev) => ev.currentTarget.classList.remove('clamp') : null }, rec.text || '');
  // comments on this record, under it (clicks there are not clicks on the record, which may open it)
  const under = y ? h('div', { class: 'lcomments', onclick: (ev) => ev.stopPropagation() }, y.comments.map((c) => commentRow(c, y.changed, { about: false }))) : null;
  const target = y ? { line: { text: e.line, origin: e.origin }, record: { ...rec.ref, text: rec.ref.text ?? (rec.text || '').slice(0, 400) } } : null;
  const comment = y ? h('button', { type: 'button', class: 'cbtn', title: 'Comment on this record', 'aria-label': 'Comment on this record',
    onclick: (ev) => { ev.stopPropagation(); inlineComment({ pageId: y.pageId, target, what: 'this record', into: under, opener: ev.currentTarget, done: (saved) => { if (saved) y.changed(); } }); } }, 'comment') : null;
  const el = h('div', { class: `rec${hit ? ' hit' : ''}${rec.drill ? ' drill' : ''}${rec.more ? ' mail' : ''}` },
    h('div', { class: 'h' }, rec.time ? h('span', { class: 'num' }, rec.time) : null, rec.who ? h('b', null, rec.who) : null, hit ? h('span', { class: 'star' }, '★ closest match') : null,
      rec.link ? h('a', { href: rec.link, target: '_blank', rel: 'noopener', onclick: (ev) => ev.stopPropagation() }, 'open ↗') : null, comment),
    t,
    meta.length ? h('details', { class: 'plain' }, h('summary', null, `${meta.length} fields`), h('div', { class: 'meta' }, meta.map(([k, v]) => [h('span', null, k), h('span', null, String(v))]))) : null,
    under);
  if (rec.drill) el.addEventListener('click', () => openSource(e, date, rec.drill.id));
  if (rec.more) el.addEventListener('click', async () => {
    if (el.querySelector('.mailbody')) { el.querySelector('.mailbody').remove(); return; }
    const m = await api(`/api/source/mail?src=${encodeURIComponent(e.source)}&offset=${rec.more.offset}&length=${rec.more.length}`).catch((err) => ({ text: err.message }));
    el.append(h('div', { class: 'mailbody', onclick: (ev) => ev.stopPropagation() }, m.from ? h('div', { class: 'muted small' }, `From ${m.from}`, m.to ? ` · to ${m.to}` : '', m.date ? ` · ${m.date}` : '') : null, h('div', { style: 'margin-top:6px' }, m.text)));
  });
  return el;
}

// People ---------------------------------------------------------------------------------------------

async function viewPeople() {
  setNav('people'); setTitle('People');
  const people = await load('/api/people');
  const years = state.overview.years.map((y) => y.id);
  let sort = store.get('peopleSort', 'total');
  let filter = '';
  const tbody = h('tbody');
  const draw = () => {
    const q = filter.toLowerCase();
    const rows = people.filter((p) => !q || p.name.toLowerCase().includes(q) || p.relationship.toLowerCase().includes(q) || p.slug.includes(q));
    rows.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'last' ? (b.last || '').localeCompare(a.last || '') : sort === 'first' ? (a.first || '9').localeCompare(b.first || '9') : b.total - a.total || a.name.localeCompare(b.name));
    tbody.replaceChildren(...rows.map((p) => h('tr', null,
      h('td', null, h('a', { href: `#/p/${p.slug}` }, p.name), ' ', readDot(p.read), p.relationship ? h('div', { class: 'rel-under' }, p.relationship.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '')) : null),
      postprocess(h('td', { class: 'rel', title: p.relationship.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'), html: mdInline(p.relationship) }), { dates: false, people: false }),
      h('td', { class: 'n' }, fmtNum(p.total)), h('td', { class: 'n' }, fmtNum(p.days)),
      h('td', { class: 'n muted wide' }, p.first ? p.first.slice(0, 7) : '—'), h('td', { class: 'n muted wide' }, p.last ? p.last.slice(0, 7) : '—'),
      h('td', { class: 'wide' }, sparkline(years.map((y) => p.byYear[y] || 0))))));
    if (!rows.length) tbody.append(h('tr', null, h('td', { colspan: 7, class: 'empty' }, 'No one matches.')));
  };
  const heads = [];
  const th = (label, key, cls) => {
    const cell = h('th', { class: cls }, key ? h('button', { type: 'button', onclick: () => { sort = key; store.set('peopleSort', key); draw(); mark(); } }, label, h('span', { class: 'sorted', 'aria-hidden': 'true' }, ' ▾')) : label);
    if (key) heads.push([key, cell]);
    return cell;
  };
  // the arrow follows the sorted column (it used to stay on the one sorted when the page opened)
  const mark = () => { for (const [key, cell] of heads) { cell.classList.toggle('sort', key === sort); cell.setAttribute('aria-sort', key !== sort ? 'none' : key === 'name' || key === 'first' ? 'ascending' : 'descending'); } };
  draw();
  setView(
    h('div', { class: 'pnav' }, h('h1', null, 'People', h('span', { class: 'sub' }, `${people.length} dossiers · mentions are counted by name across daily entries`)),
      h('input', { type: 'search', placeholder: 'Filter by name or relationship', oninput: (e) => { filter = e.target.value; draw(); }, 'aria-label': 'Filter people' })),
    h('div', { class: 'card', style: 'padding:4px 8px;overflow-x:auto' },
      h('table', { class: 'plain people' }, h('thead', null, h('tr', null, th('Name', 'name'), th('Relationship', null, 'rel'), th('Mentions', 'total', 'n'), th('Days', 'days', 'n'), th('First', 'first', 'n wide'), th('Last', 'last', 'n wide'), th(`By year ${years[0]}–${years[years.length - 1]}`, null, 'wide'))), tbody)));
  mark();
}

async function viewPerson(slug) {
  setNav('people');
  const p = await load(`/api/person/${slug}`);
  setTitle(p.name);
  const months = Object.keys(p.byMonth).sort();
  let series = [];
  if (months.length) {
    const [y0, y1] = [months[0].slice(0, 4), months[months.length - 1].slice(0, 4)].map(Number);
    for (let y = y0; y <= y1; y++) for (let m = 1; m <= 12; m++) { const id = `${y}-${pad2(m)}`; series.push({ label: id, title: monthName(id), value: p.byMonth[id] || 0, tick: m === 1 ? String(y) : '', href: p.byMonth[id] ? `#/m/${id}` : null }); }
  }
  const list = h('div');
  const mentionRow = (m) => h('div', { class: 'mention' }, h('a', { class: 'd', href: `#/d/${m.date}` }, m.date), h('span', { class: 'muted small' }, `×${m.n} `), h('span', { class: 'p', html: mdInline(m.preview) }));
  let loaded = p.mentions.length;
  const more = h('button', { type: 'button', onclick: async () => {
    more.disabled = true;
    const page = await api(`/api/person/${slug}?offset=${loaded}&limit=300`);
    list.append(...page.mentions.map(mentionRow));
    loaded += page.mentions.length;
    more.disabled = false; more.hidden = loaded >= p.mentionTotal;
    more.textContent = `Show more (${fmtNum(p.mentionTotal - loaded)} left)`;
  } }, `Show more (${fmtNum(p.mentionTotal - loaded)} left)`);
  more.hidden = loaded >= p.mentionTotal;
  list.append(...p.mentions.map(mentionRow));
  trackRead(`p/${slug}`);
  setView(
    h('div', { class: 'crumbs' }, h('a', { href: '#/people' }, 'People'), ' › ', p.name, ' ', readChip(p.read, p.readAt, `p/${slug}`)),
    h('div', { class: 'pnav' }, h('h1', null, p.name, h('span', { class: 'sub' }, p.relationship || ''))),
    questionsSection(`p/${slug}`),
    h('div', { class: 'row', style: 'margin-bottom:12px;gap:6px 14px' },
      h('div', { class: 'chips' }, p.handles.map((a) => h('span', { class: 'chip', title: a.platform }, a.platform ? `${a.platform}: ` : '', a.name))),
      p.links.length ? h('div', { class: 'row small muted', style: 'gap:4px' }, 'Related:', p.links.map((l) => h('a', { href: `#/p/${l.slug}` }, l.name))) : null),
    h('div', { class: 'tiles', style: 'margin-bottom:14px' },
      tile('Mentions', fmtNum(p.total), `on ${plural(p.days, 'day')}`), tile('First mention', p.first || '—', p.first ? dayName(p.first) : ''), tile('Last mention', p.last || '—', p.last ? dayName(p.last) : ''),
      tile('Matched as', p.patterns.slice(0, 3).join(', ') || '—', p.patterns.length > 3 ? `+${p.patterns.length - 3} more` : 'name patterns')),
    series.length ? h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'Mentions per month'), h('div', { class: 'scrollx' }, columns(series, { height: 140, label: 'mentions', tickEvery: 12 }))) : null,
    h('div', { class: 'cols section' },
      // (p.record: the lines generated from the person's tags, each date a link to its day)
      h('div', null, h('div', { class: 'card' }, quotable(`p/${slug}`, renderMd(p.md, { skipTitle: true }))),
        p.record ? h('div', { class: 'card' }, quotable(`p/${slug}`, renderMd(p.record))) : null, commentsSection(`p/${slug}`)),
      h('div', { class: 'rail' }, h('div', { class: 'card' }, h('h3', null, `Days mentioning ${p.name.split(' ')[0]}`), list, h('div', { style: 'margin-top:8px' }, more)))));
}

// Orbit ------------------------------------------------------------------------------------------------
// Who was around, week by week (scripts/orbit.js): the owner at the center and everyone they talked with in the
// chosen stretch placed closer the more they talked. Each person keeps one bearing, so they move in and out along
// it as the weeks change. Below, the most-talked-to people as lanes of months.

const ORBIT_SLOT = new Map([['Messenger', 1], ['Texts', 2], ['Calls', 2], ['Twitter', 3], ['Discord', 7], ['Telegram', 4], ['Instagram', 5], ['Facebook', 6]]);
const orbitColor = (ch) => `var(--s${ORBIT_SLOT.get(ch) || 0})`;
const ORBIT_LEGEND = [['Messenger', 'Messenger'], ['Texts', 'Texts and calls'], ['Twitter', 'Twitter'], ['Discord', 'Discord'], ['Telegram', 'Telegram'], ['Instagram', 'Instagram'], ['Facebook', 'Facebook'], ['Other', 'Other']];
const ORBIT_WINDOWS = [[4, '4 weeks'], [13, '3 months'], [52, 'a year']];
const ORBIT_RINGS = [[300, '300'], [50, '50'], [10, '10'], [2, '2']];   // interactions per 4 weeks
const ORBIT_REF = 600;      // per 4 weeks: this close to the center or closer
const ORBIT_LABELS = 16;    // names shown on the dial; the rest on hover
const ORBIT_LANES = 40;

async function viewOrbit(params) {
  setNav('orbit'); setTitle('Orbit');
  const o = await load('/api/orbit');
  const head = (sub) => h('div', { class: 'pnav' }, h('h1', null, 'Orbit', h('span', { class: 'sub' }, sub)));
  if (o.missing) {
    return setView(head('who was around, week by week'), h('div', { class: 'card empty' },
      'No orbit data yet. From the data repo, run ', h('code', null, `node ../soul-dox-kit/${o.command}`), ' (it reads every conversation, a few minutes), then reload.'));
  }
  const N = o.weeks;
  const t0 = parseDate(o.start);
  const weekDate = (i) => { const d = new Date(t0); d.setDate(d.getDate() + 7 * i); return d; };
  const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  // whole days first, so a daylight-saving hour doesn't pull a Monday into the week before
  const weekOf = (s) => Math.max(0, Math.min(N - 1, Math.floor(Math.round((parseDate(s) - t0) / 86400000) / 7)));

  // Running totals per person, so any window's sum is one subtraction
  const people = o.people.map((p, rank) => {
    const cum = new Float64Array(N + 1);
    const wk = new Float64Array(N);
    for (const [i, s] of p.w) wk[i] = s;
    for (let i = 0; i < N; i++) cum[i + 1] = cum[i] + wk[i];
    const angle = (rank * 137.50776 * Math.PI) / 180;   // golden angle: bearings spread evenly by rank
    return { ...p, cum, angle, primary: Object.keys(p.ch)[0] || 'Other' };
  });
  const totalWeek = new Float64Array(N);
  for (const p of o.people) for (const [i, s] of p.w) totalWeek[i] += s;

  let win = store.get('orbitWindow', 13);
  let week = params.get('w') ? weekOf(params.get('w')) : N - 1;
  let timer = null;

  // ---- the dial ----
  const S = 640, C = S / 2, R0 = 52, R1 = 300;
  const closeness = (s4) => Math.min(1, Math.log10(1 + s4) / Math.log10(1 + ORBIT_REF));
  const radius = (s4) => R1 - (R1 - R0) * closeness(s4);
  const dial = svg('svg', { class: 'orbit-dial', viewBox: `0 0 ${S} ${S}`, role: 'img', 'aria-label': 'People by how much they were talked with' });
  for (const [v, label] of ORBIT_RINGS) {
    const r = radius(v);
    dial.append(svg('circle', { class: 'ring', cx: C, cy: C, r }), svg('text', { class: 'ring-label', x: C + 4, y: C - r - 3 }, label));
  }
  dial.append(svg('text', { class: 'ring-label', x: C + 4, y: C - R1 - 16 }, 'interactions per 4 weeks'));
  dial.append(svg('circle', { class: 'me', cx: C, cy: C, r: 9 }), svg('text', { class: 'me-label', x: C, y: C + 24, 'text-anchor': 'middle' }, o.owner));
  const layer = svg('g');
  dial.append(layer);
  const nodes = new Map();   // key -> { g, dot, label }
  const nodeFor = (p) => {
    let n = nodes.get(p.key);
    if (n) return n;
    const dot = svg('circle', { r: 4, fill: orbitColor(p.primary) });
    const label = svg('text', { class: 'p-label' }, p.name);
    const g = svg('g', { class: 'p', tabindex: '0' }, dot, label);
    if (p.slug) g.addEventListener('click', () => { location.hash = `#/p/${p.slug}`; });
    onTip(g, () => [h('div', { class: 'big' }, p.name), tipRow(`in these ${ORBIT_WINDOWS.find((x) => x[0] === win)[1]}`, fmtNum(Math.round(score(p)))),
      ...Object.entries(p.ch).slice(0, 4).map(([c, v]) => tipRow(c, fmtNum(Math.round(v)), orbitColor(c))),
      h('div', { class: 'muted small' }, `all time · ${p.first.slice(0, 7)} to ${p.last.slice(0, 7)}`)]);
    layer.append(g);
    n = { g, dot, label };
    nodes.set(p.key, n);
    return n;
  };
  const score = (p) => p.cum[week + 1] - p.cum[Math.max(0, week - win + 1)];

  // ---- side list, timeline strip and controls ----
  const list = h('div', { class: 'orbit-list' });
  const when = h('div', { class: 'orbit-when' });
  const slider = h('input', { type: 'range', id: 'orbit-week', min: 0, max: N - 1, value: week, 'aria-label': 'Week' });
  const strip = svg('svg', { class: 'orbit-strip', viewBox: `0 0 ${N} 40`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const tmax = Math.log10(1 + Math.max(...totalWeek));
  totalWeek.forEach((v, i) => { if (v) { const hgt = 38 * Math.log10(1 + v) / tmax; strip.append(svg('rect', { x: i, y: 40 - hgt, width: 1.05, height: hgt, fill: 'var(--q2)' })); } });
  const marker = svg('rect', { class: 'marker', x: 0, y: 0, width: 2, height: 40 });
  strip.append(marker);
  const years = h('div', { class: 'orbit-years' });
  for (let y = t0.getFullYear() + 1; y <= weekDate(N - 1).getFullYear(); y++) {
    const i = weekOf(`${y}-01-01`);
    if (y % (N > 600 ? 2 : 1) === 0) years.append(h('span', { style: `left:${(100 * i) / N}%` }, String(y)));
  }
  const playBtn = h('button', { type: 'button', onclick: () => (timer ? stop() : play()) }, 'Play');
  const step = (d) => { week = Math.max(0, Math.min(N - 1, week + d)); draw(); };
  const winChips = h('div', { class: 'chips' }, ORBIT_WINDOWS.map(([w, label]) => h('button', { type: 'button', class: `chip${w === win ? ' on' : ''}`, dataset: { w }, onclick: (e) => {
    win = w; store.set('orbitWindow', w);
    for (const b of winChips.children) b.classList.toggle('on', Number(b.dataset.w) === w);
    draw();
  } }, label)));
  slider.addEventListener('input', () => { week = Number(slider.value); draw(); });
  function play() {
    if (week >= N - 1) week = 0;
    playBtn.textContent = 'Pause';
    timer = setInterval(() => {
      if (!dial.isConnected) return stop();
      if (week >= N - 1) return stop();
      week++; draw();
    }, 110);
  }
  function stop() { clearInterval(timer); timer = null; playBtn.textContent = 'Play'; }

  function draw() {
    slider.value = week;
    marker.setAttribute('x', week - 1);
    const end = weekDate(week), begin = weekDate(Math.max(0, week - win + 1));
    end.setDate(end.getDate() + 6);
    replace(when, h('strong', null, `${shortDate(ymd(begin))} – ${shortDate(ymd(end))}`), ' ',
      h('a', { href: `#/m/${ymd(end).slice(0, 7)}` }, monthName(ymd(end).slice(0, 7))));
    setHash(`#/orbit?w=${ymd(weekDate(week))}`);
    const scored = people.map((p) => ({ p, s: score(p) })).filter((x) => x.s * 4 / win >= 0.5).sort((a, b) => b.s - a.s);
    const shown = new Set();
    const placed = [];   // label boxes already drawn, so a name that would overlap one waits for hover
    // names stay about 11px on screen however small the dial is drawn
    const px = Math.min(20, Math.max(11, (11 * S) / (dial.getBoundingClientRect().width || S)));
    dial.style.setProperty('--orbit-label', `${px.toFixed(1)}px`);
    const fits = (b) => !placed.some((q) => b.x0 < q.x1 && q.x0 < b.x1 && Math.abs(b.y - q.y) < px + 2);
    scored.forEach(({ p, s }, i) => {
      const s4 = (s * 4) / win;
      const r = radius(s4);
      const n = nodeFor(p);
      const x = C + r * Math.cos(p.angle), y = C + r * Math.sin(p.angle);
      n.g.style.transform = `translate(${x}px, ${y}px)`;
      n.g.style.opacity = 1;
      n.dot.setAttribute('r', (2.5 + 2.2 * Math.log10(1 + s4)).toFixed(1));
      const right = Math.cos(p.angle) >= 0;
      n.label.setAttribute('x', right ? px * 0.7 : -px * 0.7);
      n.label.setAttribute('y', px * 0.36);
      n.label.setAttribute('text-anchor', right ? 'start' : 'end');
      const wide = 0.57 * px * p.name.length + 4;
      const box = { x0: right ? x + 6 : x - 6 - wide, x1: right ? x + 6 + wide : x - 6, y };
      const show = i < ORBIT_LABELS && fits(box);
      if (show) placed.push(box);
      n.label.style.display = show ? '' : 'none';
      n.g.classList.toggle('link', Boolean(p.slug));
      shown.add(p.key);
    });
    for (const [k, n] of nodes) if (!shown.has(k)) { n.g.style.opacity = 0; n.label.style.display = 'none'; }
    const top = scored.slice(0, 20);
    replace(list, top.length ? hbars(top.map(({ p, s }) => ({ label: p.name, value: Math.round(s), color: orbitColor(p.primary), href: p.slug ? `#/p/${p.slug}` : '#/orbit' })))
      : h('div', { class: 'empty' }, 'No conversations recorded in these weeks.'));
  }

  // ---- lanes: the most-talked-to people, month by month ----
  const months = [];
  for (let d = new Date(t0.getFullYear(), t0.getMonth(), 1); d <= weekDate(N - 1); d.setMonth(d.getMonth() + 1)) months.push(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`);
  const mIndex = new Map(months.map((m, i) => [m, i]));
  let laneSort = store.get('orbitLaneSort', 'first');
  const laneBox = h('div', { class: 'scrollx' });
  const CELL = 4, ROW = 15, LBL = 150;
  const bins = [1, 8, 30, 100, 300];
  const binOf = (v) => { let b = 0; for (let i = 0; i < bins.length; i++) if (v >= bins[i]) b = i + 1; return b; };
  function drawLanes() {
    const lane = people.slice(0, ORBIT_LANES).slice().sort((a, b) => laneSort === 'total' ? b.total - a.total : a.first.localeCompare(b.first));
    const W = LBL + months.length * CELL + 8, H = lane.length * ROW + 22;
    const el = svg('svg', { class: 'orbit-lanes', width: W, height: H, viewBox: `0 0 ${W} ${H}` });
    months.forEach((m, i) => { if (m.endsWith('-01') && Number(m.slice(0, 4)) % 2 === 0) el.append(svg('text', { class: 'tick', x: LBL + i * CELL, y: H - 6 }, m.slice(0, 4)), svg('line', { class: 'grid', x1: LBL + i * CELL, x2: LBL + i * CELL, y1: 0, y2: H - 18 })); });
    lane.forEach((p, r) => {
      const y = r * ROW;
      const name = svg('text', { class: 'lane-name', x: LBL - 8, y: y + 11, 'text-anchor': 'end' }, p.name.length > 22 ? p.name.slice(0, 21) + '…' : p.name);
      el.append(p.slug ? svg('a', { href: `#/p/${p.slug}` }, name) : name);
      const byMonth = new Map();
      for (const [i, s] of p.w) { const m = ymd(weekDate(i)).slice(0, 7); byMonth.set(m, (byMonth.get(m) || 0) + s); }
      for (const [m, v] of byMonth) {
        const b = binOf(v); if (!b) continue;
        const cell = svg('rect', { x: LBL + mIndex.get(m) * CELL, y: y + 2, width: CELL - 0.5, height: ROW - 4, rx: 1, fill: `var(--q${b})`, class: 'cell' });
        onTip(cell, () => [h('div', { class: 'big' }, `${p.name} · ${monthName(m)}`), tipRow('interactions', fmtNum(Math.round(v)))]);
        cell.addEventListener('click', () => { week = weekOf(`${m}-28`); draw(); dial.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
        el.append(cell);
      }
    });
    replace(laneBox, el);
  }
  const laneChips = h('div', { class: 'chips' }, [['first', 'By first contact'], ['total', 'By total']].map(([k, label]) => h('button', { type: 'button', class: `chip${k === laneSort ? ' on' : ''}`, dataset: { k }, onclick: () => {
    laneSort = k; store.set('orbitLaneSort', k);
    for (const b of laneChips.children) b.classList.toggle('on', b.dataset.k === k);
    drawLanes();
  } }, label)));

  const legend = h('div', { class: 'chips small' }, ORBIT_LEGEND.map(([c, label]) => h('span', { class: 'chip' }, h('span', { class: 'swatch round', style: `background:${orbitColor(c)}` }), label)));
  const total = o.people.reduce((n, p) => n + p.total, 0);
  setView(
    head(`who was around, week by week · ${fmtNum(o.people.length)} people, ${fmtNum(Math.round(total))} interactions from texts, calls, DMs, group chats and replies`),
    h('div', { class: 'orbit-grid' },
      h('div', { class: 'card orbit' },
        h('div', { class: 'orbit-controls' }, when, h('div', { class: 'spacer' }), winChips),
        dial,
        h('div', { class: 'orbit-scrub' }, strip, years, slider),
        h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { type: 'button', onclick: () => step(-1), 'aria-label': 'Previous week' }, '←'), playBtn,
          h('button', { type: 'button', onclick: () => step(1), 'aria-label': 'Next week' }, '→'), h('div', { class: 'spacer' }), legend)),
      h('div', { class: 'card' }, h('h3', null, 'Most in touch'), list,
        h('p', { class: 'muted small', style: 'margin:10px 0 0' }, 'An interaction is a message either way in a one-on-one thread, a text, or a reply. In group chats, other people’s messages count at ',
          `${o.weights.group}× and only on days ${o.owner} wrote there; a call counts as ${o.weights.call}. Likes don’t count. Built ${shortDate(o.built.slice(0, 10))}.`))),
    h('div', { class: 'card section' }, h('div', { class: 'chart-title' }, `The ${ORBIT_LANES} most talked-to, by month`, h('span', { class: 'spacer' }), laneChips), laneBox,
      h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Click a month to move the dial there.')));
  draw();
  drawLanes();
}

// Reviews ----------------------------------------------------------------------------------------------
// Side-by-side comparisons an agent leaves for the reader (ui/server.js, "Reviews"): pick the best option for each
// item, or none, and add a note. Picks save as they're made, per reader, for the agent to read back.

async function viewReviews() {
  setNav('review'); setTitle('Reviews');
  const list = await load('/api/reviews');
  setView(h('div', { class: 'pnav' }, h('h1', null, 'Reviews', h('span', { class: 'sub' }, 'comparisons waiting for your judgment'))),
    list.length ? h('div', { class: 'card' }, list.map((r) => h('div', { class: 'mention' }, h('a', { href: `#/review/${r.name}` }, r.title), h('span', { class: 'muted small' }, ` ${plural(r.items, 'item')}`))))
      : h('div', { class: 'card empty' }, 'Nothing to review.'));
}

async function viewReview(name) {
  setNav('review');
  const r = await load(`/api/review/${name}`);
  setTitle(r.title);
  const picks = r.picks || {};
  const counts = () => {
    const done = r.items.filter((it) => picks[it.id] && picks[it.id].choice).length;
    const tally = {};
    for (const it of r.items) { const c = picks[it.id] && picks[it.id].choice; if (c) tally[c] = (tally[c] || 0) + 1; }
    return `${done} of ${r.items.length} picked${done ? ' · ' + Object.entries(tally).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') : ''}`;
  };
  const progress = h('span', { class: 'sub' }, counts());
  const save = async (it, patch) => {
    picks[it.id] = { ...(picks[it.id] || {}), ...patch };
    try { await post(`/api/review/${name}/pick`, { item: it.id, choice: picks[it.id].choice || null, note: picks[it.id].note || '' }); progress.textContent = counts(); }
    catch (e) { toast(`Not saved: ${e.message}`); }
  };
  const card = (it, i) => {
    const opts = h('div', { class: 'review-opts' });
    const draw = () => replace(opts, [...r.options, 'none'].map((o) => {
      const res = it.results[o];
      if (o !== 'none' && !res) return null;
      const on = picks[it.id] && picks[it.id].choice === o;
      return h('button', { type: 'button', class: `review-opt${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false', onclick: () => { save(it, { choice: on ? null : o }); draw(); } },
        h('div', { class: 'review-opt-head' }, h('strong', null, o === 'none' ? 'None of these are right' : o), res && res.seconds != null ? h('span', { class: 'muted small' }, `${res.seconds}s`) : null),
        res ? h('div', { class: 'review-text' }, res.text || h('em', { class: 'muted' }, '(empty)')) : null,
        res && res.detail ? h('div', { class: 'review-detail muted small' }, res.detail) : null);
    }));
    draw();
    const note = h('textarea', { id: `note-${it.id}`, rows: 2, placeholder: 'Notes (what it got wrong, what matters here)…', onchange: (e) => save(it, { note: e.target.value }) });
    note.value = (picks[it.id] && picks[it.id].note) || '';
    return h('div', { class: 'card review-item', id: `item-${it.id}` },
      h('div', { class: 'review-media' },
        h('a', { href: `/api/review/${name}/file/${it.file}`, target: '_blank', rel: 'noopener' }, h('img', { src: `/api/review/${name}/file/${it.file}`, alt: it.label, loading: i < 2 ? 'eager' : 'lazy' })),
        h('div', { class: 'small' }, h('strong', null, `${i + 1}. ${it.label}`)),
        it.context ? h('div', { class: 'review-context muted small' }, it.context) : null),
      h('div', { class: 'review-side' }, opts, note));
  };
  setView(h('div', { class: 'crumbs' }, h('a', { href: '#/review' }, 'Reviews'), ' › ', r.title),
    h('div', { class: 'pnav' }, h('h1', null, r.title, progress)),
    r.intro ? h('p', { class: 'muted', style: 'max-width:70ch;margin-top:0' }, r.intro) : null,
    r.items.map(card));
}

// Sources ----------------------------------------------------------------------------------------------

async function viewSources() {
  setNav('sources'); setTitle('Sources');
  const [src, status] = await Promise.all([load('/api/sources'), load('/api/status')]);
  const top = src.families.slice(0, SLOTS);
  const years = [...new Set(src.months.map((m) => m.slice(0, 4)))];
  let gran = store.get('sourcesGran', 'year');
  const chartWrap = h('div', { class: 'scrollx' }), legendWrap = h('div'), tableWrap = h('div', { hidden: true, style: 'margin-top:10px;overflow-x:auto' });
  const build = () => {
    const cats = gran === 'year' ? years : src.months;
    const agg = (vals) => gran === 'year' ? years.map((y) => src.months.reduce((a, m, i) => a + (m.startsWith(y) ? vals[i] : 0), 0)) : vals;
    const series = top.map((f) => ({ name: f, color: famColor(f), values: agg(src.rows[f] || []) }));
    const rest = src.families.slice(SLOTS);
    if (rest.length) series.push({ name: `Other (${rest.length})`, color: 'var(--s0)', values: agg(src.months.map((_, i) => rest.reduce((a, f) => a + ((src.rows[f] || [])[i] || 0), 0))) });
    const { el, legend } = stackedColumns(cats, series, { height: 260, href: (c) => (gran === 'year' ? `#/y/${c}` : `#/m/${c}`), tickEvery: gran === 'year' ? 1 : 12 });
    chartWrap.replaceChildren(el); legendWrap.replaceChildren(legend);
    tableWrap.replaceChildren(h('table', { class: 'plain' }, h('thead', null, h('tr', null, h('th', null, gran), series.map((s) => h('th', { class: 'n' }, s.name)))),
      h('tbody', null, cats.map((c, i) => h('tr', null, h('td', null, h('a', { href: gran === 'year' ? `#/y/${c}` : `#/m/${c}` }, c)), series.map((s) => h('td', { class: 'n' }, fmtNum(s.values[i]))))))));
  };
  build();
  const granSel = h('select', { onchange: (e) => { gran = e.target.value; store.set('sourcesGran', gran); build(); } }, h('option', { value: 'year', selected: gran === 'year' }, 'per year'), h('option', { value: 'month', selected: gran === 'month' }, 'per month'));
  const stIcon = { current: '✓', stale: '▲', todo: '○', sparse: '·', waiting: '…', ready: '✓' };
  const stText = { current: 'current', stale: 'stale', todo: 'to do', sparse: 'sparse', waiting: 'waiting on months', ready: 'ready to write' };
  setView(
    h('div', { class: 'pnav' }, h('h1', null, 'Sources', h('span', { class: 'sub' }, 'which platforms the record comes from, over time'))),
    h('div', { class: 'card' },
      h('div', { class: 'chart-title' }, 'Events by source', granSel, h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'chip', onclick: () => { tableWrap.hidden = !tableWrap.hidden; } }, 'table')),
      legendWrap, chartWrap, tableWrap,
      h('p', { class: 'muted small', style: 'margin:8px 0 0' }, `The ${SLOTS} largest sources keep their own color everywhere in the app; the rest are folded into Other.`)),
    h('div', { class: 'card section' }, h('h2', null, 'All sources'), hbars(src.families.map((f) => ({ label: f, value: (src.rows[f] || []).reduce((a, b) => a + b, 0), color: famColor(f) })))),
    h('div', { class: 'card section' }, h('h2', null, 'Rollup status'),
      h('p', { class: 'muted small' }, 'Whether each month and year has a summary, and whether new source data has arrived since it was written (same rules as scripts/rollup-status.js).'),
      h('div', { class: 'legend', style: 'margin-bottom:8px' }, Object.entries(stText).map(([k, v]) => h('span', { class: `status ${k}` }, h('span', { class: 'ic' }, stIcon[k]), v))),
      h('div', { style: 'overflow-x:auto' }, h('table', { class: 'plain' },
        h('thead', null, h('tr', null, h('th', null, 'Year'), h('th', null, 'Yearly'), h('th', { class: 'n' }, 'Days'), h('th', null, 'Months'))),
        h('tbody', null, status.map((y) => h('tr', null,
          h('td', null, h('a', { href: `#/y/${y.id}` }, y.id)),
          h('td', null, h('span', { class: `status ${y.state}` }, h('span', { class: 'ic' }, stIcon[y.state]), stText[y.state]), y.yearlyOnly ? h('span', { class: 'muted small' }, ' (yearly only)') : null),
          h('td', { class: 'n' }, y.days),
          h('td', null, h('div', { class: 'chips' }, y.months.map((m) => h('a', { class: `status ${m.state}`, href: `#/m/${m.id}`, title: `${monthName(m.id)}: ${m.days} days, ${m.events} events${m.reasons.length ? ' — ' + m.reasons.join('; ') : ''}` }, h('span', { class: 'ic' }, stIcon[m.state]), MON[+m.id.slice(5) - 1])))))))))));
}

// Search --------------------------------------------------------------------------------------------------

// Two modes, remembered per browser: exact words (the viewer's own index) and by meaning (the kit's search index,
// which also covers the full text of messages and posts).
async function viewSearch(params) {
  setNav(null);
  const q = params.get('q') || '';
  const mode = params.get('mode') || store.get('searchMode', 'words');
  store.set('searchMode', mode);
  const kinds = (params.get('in') || '').split(',').filter(Boolean);
  setTitle(q ? `“${q}”` : 'Search');
  $('#q').value = q;
  const modeChip = (m, label) => h('a', { class: `chip ${mode === m ? 'on' : ''}`, href: `#/search?q=${encodeURIComponent(q)}&mode=${m}` }, label);
  const modes = h('div', { class: 'chips modes' }, modeChip('words', 'Exact words'), modeChip('meaning', 'By meaning'));
  if (mode === 'meaning') return viewMeaning(q, params, modes);
  if (!q.trim()) return setView(modes, h('div', { class: 'empty' }, 'Type something in the search box. Use quotes for an exact phrase; several words must all appear.'));
  const r = await load(`/api/search?q=${encodeURIComponent(q)}&in=${kinds.join(',')}&limit=300`);
  const re = new RegExp(`(${r.terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  const mark = (s) => h('span', null, ...s.split(re).map((part, i) => (i % 2 ? h('mark', null, part) : part)));
  const kindChip = (k, label) => h('a', { class: `chip ${kinds.includes(k) ? 'on' : ''}`, href: `#/search?q=${encodeURIComponent(q)}&in=${kinds.includes(k) ? '' : k}` }, label, h('span', { class: 'n' }, r.counts[k] ?? 0));
  const hist = state.overview.years.map((y) => ({ label: y.id, value: r.byYear[y.id] || 0, href: `#/search?q=${encodeURIComponent(q)}&in=day&from=${y.id}` }));
  setView(
    h('div', { class: 'pnav' }, h('h1', null, `Search`, h('span', { class: 'sub' }, `${r.total} result${r.total === 1 ? '' : 's'} for “${q}”`))),
    modes,
    h('div', { class: 'chips', style: 'margin-bottom:12px' }, kindChip('day', 'days'), kindChip('month', 'months'), kindChip('year', 'years'), kindChip('person', 'people'), kindChip('doc', 'docs')),
    r.counts.day ? h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'Days matching, by year'), columns(hist, { height: 120, label: 'days', tickEvery: 1 })) : null,
    h('div', { class: 'card section' }, r.hits.length ? r.hits.map((x) => h('div', { class: 'hit' },
      h('div', null, h('span', { class: 'k' }, x.kind), h('a', { class: 't', href: hrefFor(x) }, x.title), x.n > 1 ? h('span', { class: 'muted small' }, ` · ${x.n} matches`) : null),
      h('div', { class: 's' }, mark(x.snippet)))) : h('div', { class: 'empty' }, 'Nothing found.')));
}
const MEANING_KINDS = [['day', 'days'], ['month,year', 'summaries'], ['person', 'people'], ['memory,life', 'docs'], ['message', 'messages'], ['link', 'links'], ['activity', 'activity logs']];
const MEANING_LABEL = { day: 'day', activity: 'activity', month: 'month', year: 'year', person: 'person', memory: 'doc', life: 'doc', message: 'message', link: 'link' };
const MEANING_STOP = new Set('the and for with about when what where who why how did does was were have has had that this from into your you our are not but all any can could would should just also then than them they she her his him its'.split(' '));

async function viewMeaning(q, params, modes) {
  const kinds = params.get('in') || '', from = params.get('from') || '', to = params.get('to') || '';
  const here = (patch) => `#/search?${new URLSearchParams({ q, mode: 'meaning', in: kinds, from, to, ...patch })}`;
  const head = (sub) => h('div', { class: 'pnav' }, h('h1', null, 'Search', h('span', { class: 'sub' }, sub)));
  if (!q.trim()) {
    return setView(head('by meaning'), modes, h('div', { class: 'empty' },
      'Ask a question or describe what you’re looking for: “when did I first talk about moving”, “fights about money”, “who did I play board games with”. ',
      'It finds passages that say it in other words too. Put a name or phrase in "quotes" to require it.'));
  }
  setView(head(`for “${q}”`), modes, h('div', { class: 'empty' }, 'Searching… (the first search after the viewer starts takes a few seconds)'));
  const r = await load(`/api/meaning?q=${encodeURIComponent(q)}&in=${encodeURIComponent(kinds)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=40`);
  if (r.unavailable) return setView(head(`for “${q}”`), modes, h('div', { class: 'empty' }, r.unavailable));
  const terms = [...new Set((q.toLowerCase().match(/[a-z0-9&]{3,}/g) || []).filter((w) => !MEANING_STOP.has(w)))];
  const re = terms.length ? new RegExp(`\\b(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi') : null;
  const mark = (s) => (re ? s.split(re).map((part, i) => (i % 2 ? h('mark', null, part) : part)) : s);
  const kindChip = ([k, label]) => h('a', { class: `chip ${kinds === k ? 'on' : ''}`, href: here({ in: kinds === k ? '' : k }) }, label);
  const dates = h('form', { class: 'chips meaning-dates', onsubmit: (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    location.hash = here({ from: String(f.get('from') || '').trim(), to: String(f.get('to') || '').trim() });
  } },
    h('input', { name: 'from', value: from, placeholder: 'from (2016)', 'aria-label': 'From date', size: 10, inputmode: 'numeric' }),
    h('input', { name: 'to', value: to, placeholder: 'to (2016-06)', 'aria-label': 'To date', size: 10, inputmode: 'numeric' }),
    h('button', { class: 'chip', type: 'submit' }, 'Dates'),
    from || to ? h('a', { class: 'chip', href: here({ from: '', to: '' }) }, 'any time') : null);
  const hit = (x) => {
    const long = x.text.split('\n').length > 6 || x.text.length > 600;
    const body = h('div', { class: `s pre${long ? ' clamp' : ''}` }, mark(x.text));
    return h('div', { class: 'hit' },
      h('div', null, h('span', { class: 'k' }, MEANING_LABEL[x.kind] || x.kind), h('a', { class: 't', href: x.href }, x.title),
        h('span', { class: 'muted small' }, ` · ${x.matched === 'both' ? 'meaning + words' : x.matched}`)),
      body,
      long ? h('button', { class: 'chip more', type: 'button', onclick: (e) => { body.classList.toggle('clamp'); e.target.textContent = body.classList.contains('clamp') ? 'more' : 'less'; } }, 'more') : null);
  };
  setView(
    head(`${r.results.length} passage${r.results.length === 1 ? '' : 's'} for “${q}”`),
    modes,
    h('div', { class: 'chips', style: 'margin-bottom:8px' }, MEANING_KINDS.filter(([k]) => r.messages || k !== 'message').map(kindChip)),
    dates,
    h('div', { class: 'card section' }, r.results.length ? r.results.map(hit) : h('div', { class: 'empty' }, 'Nothing found.')),
    h('div', { class: 'muted small', style: 'margin:8px 2px' }, `Searched ${r.count.toLocaleString()} passages in ${r.ms} ms · index built ${r.built.slice(0, 10)}${r.messages ? ' · includes messages and posts' : ''}`));
}

function hrefFor(x) { return x.kind === 'day' ? `#/d/${x.id}` : x.kind === 'month' ? `#/m/${x.id}` : x.kind === 'year' ? `#/y/${x.id}` : x.kind === 'person' ? `#/p/${x.id}` : `#/doc/${x.id}`; }

// Docs ----------------------------------------------------------------------------------------------------

async function viewDocs() {
  setNav('docs'); setTitle('Docs');
  const docs = await load('/api/docs');
  const groups = new Map();
  for (const d of docs) { if (!groups.has(d.group)) groups.set(d.group, []); groups.get(d.group).push(d); }
  const names = { root: 'Project', memory: 'Memory — LLM context documents', life: 'Life — tasks, projects, recipes', meta: 'Meta — sources, setup, roadmap', genetics: 'Genetics — what the raw DNA data says' };
  const link = (d) => h('a', { href: `#/doc/${d.path}` }, d.title, h('span', { class: 'p' }, d.path.split('/').pop()));
  // Files directly in the folder are listed; each subfolder (memory/keep, life/projects…) folds into its own section.
  const section = (list) => {
    const top = list.filter((d) => d.path.split('/').length <= 2);
    const subs = new Map();
    for (const d of list) { const parts = d.path.split('/'); if (parts.length > 2) { if (!subs.has(parts[1])) subs.set(parts[1], []); subs.get(parts[1]).push(d); } }
    return [top.map(link), [...subs.entries()].map(([name, items]) => h('details', { class: 'plain', open: items.length <= 8 },
      h('summary', null, `${name}/ `, h('span', { class: 'muted small' }, `${items.length} files`)), h('div', { class: 'doclist', style: 'margin-left:12px' }, items.map(link))))];
  };
  setView(
    h('div', { class: 'pnav' }, h('h1', null, 'Docs', h('span', { class: 'sub' }, 'the non-timeline markdown in the archive'))),
    h('div', { class: 'cols-even' }, [...groups.entries()].map(([g, list]) => h('div', { class: 'card doclist' }, h('h3', null, names[g] || g), section(list)))));
}
async function viewDoc(rel) {
  setNav('docs');
  const d = await load(`/api/doc?path=${encodeURIComponent(rel)}`);
  const title = (d.md.match(/^#\s+(.+)$/m) || [])[1] || rel;
  setTitle(title);
  trackRead(`doc/${rel}`);
  setView(h('div', { class: 'crumbs' }, h('a', { href: '#/docs' }, 'Docs'), ' › ', rel, ' ', readChip(d.read, d.readAt, `doc/${rel}`)), questionsSection(`doc/${rel}`), h('div', { class: 'prose' }, h('div', { class: 'card' }, quotable(`doc/${rel}`, renderMd(d.md))), commentsSection(`doc/${rel}`)));
}

// What's new ------------------------------------------------------------------------------------------------

async function viewNew() {
  setNav('new'); setTitle("What's new");
  const n = await load('/api/new');
  const KIND = { year: 'Yearly summaries', month: 'Monthly summaries', person: 'People', doc: 'Docs', day: 'Days' };
  const groupKind = (items) => { const g = new Map(); for (const x of items) { if (!g.has(x.kind)) g.set(x.kind, []); g.get(x.kind).push(x); } return g; };
  const dayChips = (days) => {
    // Days grouped by month, newest first, as compact chips.
    const byMonth = new Map();
    for (const x of days) { const m = x.id.slice(2, 9); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(x); }
    return [...byMonth.entries()].map(([m, list]) => h('div', null, h('div', { class: 'small', style: 'margin:6px 0 4px' }, h('a', { href: `#/m/${m}` }, monthName(m)), h('span', { class: 'muted' }, ` · ${list.length}`)),
      h('div', { class: 'chips' }, list.map((x) => h('a', { class: 'chip', href: `#/${x.id}`, title: x.readAt ? `read ${shortDate(x.readAt.slice(0, 10))}` : '' }, x.id.slice(10))))));
  };
  const section = (title, items, total, counts) => {
    if (!total) return h('div', { class: 'card' }, h('h2', null, title), h('div', { class: 'muted' }, 'Nothing.'));
    const g = groupKind(items);
    return h('div', { class: 'card newgroup' }, h('h2', null, title, h('span', { class: 'muted', style: 'font-weight:400' }, ` ${fmtNum(total)}`)),
      [...g.entries()].map(([k, list]) => h('div', null, h('h3', null, KIND[k], h('span', { class: 'muted', style: 'font-weight:400' }, ` ${counts[k]}`)),
        k === 'day' ? dayChips(list) : h('div', null, list.map((x) => h('div', { class: 'mention' }, h('a', { href: `#/${x.id}` }, x.title), x.readAt ? h('span', { class: 'muted small' }, ` · read ${shortDate(x.readAt.slice(0, 10))}`) : null))))),
      items.length < total ? h('p', { class: 'muted small' }, `Showing the newest ${items.length} of ${fmtNum(total)}.`) : null);
  };
  const markAll = h('button', { type: 'button', onclick: async () => {
    if (!confirm('Mark every page in the archive as read now? From then on only changes and new pages will be flagged.')) return;
    const r = await post('/api/read-all'); toast(`Marked ${fmtNum(r.marked)} pages as read`); await loadOverview(); router();
  } }, 'Mark everything as read');
  setView(
    h('div', { class: 'pnav' }, h('h1', null, "What's new", h('span', { class: 'sub' }, `for ${state.me?.user || 'you'} · pages are marked read after a few seconds on screen`)), markAll),
    section('Changed since you read them', n.changed, n.changedTotal, n.changedCounts),
    h('div', { class: 'section' }, section('Not yet read', n.unread, n.unreadTotal, n.unreadCounts)));
}

// Comments --------------------------------------------------------------------------------------------------
// Stored in meta/comments.md so agents can read and resolve them (the kit's scripts/lib/comments.js). A comment
// is about a page and may point at one thing on it: a line of a day, a raw record behind a line, or a passage
// (the words selected). Those show where they belong: under the line, under the record in the drawer, or as a
// mark on the words with the comment in the page's card, which lists everything else.

// The card under a page. It reads the page's comments and lays them out. hooks, all optional:
//   place(comments) -> the ids shown elsewhere on the page (a day's lines and records); called on every read
//   show(comment)      brings one of those to the reader (#/d/2019-06-09?c=<id>)
//   placedNote(n)      what to say about the n shown elsewhere
// The element has reload() (read again: a comment was added or changed somewhere on the page), redraw() (lay
// the same ones out again) and comments.
function commentsSection(pageId, hooks = {}) {
  const wrap = h('div', { class: 'card section', id: 'comments' });
  // a link to one comment opens on it; coming back to the page returns to where the reader was instead
  let wanted = state.restoreY ? null : new URLSearchParams(location.hash.split('?')[1] || '').get('c');
  let file = '';
  const render = () => {
    const comments = wrap.comments;
    const elsewhere = hooks.place ? hooks.place(comments) : new Set();
    const here = comments.filter((c) => !elsewhere.has(c.id));
    replace(wrap, h('h3', null, 'Comments', h('span', { class: 'muted', style: 'font-weight:400' }, ` ${here.length}`)),
      h('p', { class: 'muted small', style: 'margin:0 0 6px' }, `Corrections or context for this page. They go to ${file}, which agents check when they work on it. `,
        hooks.place ? 'For one line, use “comment” beside it; for a few words, select them.' : 'For a few words of the text, select them.'),
      elsewhere.size && hooks.placedNote ? h('p', { class: 'muted small', style: 'margin:0 0 6px' }, hooks.placedNote(elsewhere.size)) : null,
      here.map((c) => commentRow(c, changed, { about: 'here', onQuote: showPassage })), commentForm(pageId, changed));
    markPassages(pageId, here);
    const c = wanted && comments.find((x) => x.id === wanted);
    wanted = null;
    if (c) setTimeout(() => (elsewhere.has(c.id) && hooks.show ? hooks.show(c) : document.querySelector(`mark.cmark[data-c="${CSS.escape(c.id)}"]`) ? showPassage(c) : flashComment(c.id)), 60);
  };
  const draw = async () => {
    const r = await api(`/api/comments?page=${encodeURIComponent(pageId)}`);
    if (!wrap.isConnected) return;   // the reader has moved on
    file = r.file; wrap.comments = r.comments;
    render();
  };
  const changed = () => { refreshCommentCount(); return draw(); };
  wrap.reload = changed; wrap.redraw = render;
  draw().catch(() => replace(wrap, h('div', { class: 'muted small' }, 'Comments unavailable.')));
  return wrap;
}

// What a comment is about, above its text. mode: 'full' (the Comments page) and 'here' (a page's own card) say
// it all; 'quote' (under its line) only the words quoted; 'record' (in the drawer, its record not found) how the
// record began.
function commentAbout(c, mode, onQuote) {
  const t = c.target;
  if (!t || !mode) return null;
  const out = [];
  const said = (text) => h('div', { class: 'cabout' }, text);
  if (t.line && (mode === 'full' || mode === 'here')) {
    out.push(said(c.where && c.where.gone ? 'On a line that is no longer on this day:' : t.record ? 'On a record behind the line:' : 'On the line:'),
      h('blockquote', { class: 'qquote', html: mdInline(t.line.text) }));
  }
  if (t.record && mode !== 'quote') {
    const when = Number.isFinite(t.record.time) ? new Date(t.record.time).toLocaleString() : t.record.time;
    const from = [t.record.plugin || t.record.kind, when].filter(Boolean).join(', ');
    out.push(said(`${out.length ? 'the' : 'The'} record${from ? ` (${from})` : ''}${t.record.text ? ', which began:' : ''}`), t.record.text ? h('blockquote', { class: 'qquote' }, t.record.text) : null);
  }
  if (t.quote) {
    out.push(out.length ? said('these words:') : null,
      h('blockquote', { class: `qquote${onQuote ? ' link' : ''}`, title: onQuote ? 'Show these words on the page' : null, onclick: onQuote ? () => onQuote(c) : null }, t.quote));
  }
  return out;
}

// opts: { showPage: link to its page (the Comments page), about: see commentAbout(), onQuote(c) }
function commentRow(c, redraw, opts = {}) {
  const act = async (status, reply) => {
    try { await post('/api/comments/status', { id: c.id, status, ...(reply ? { reply } : {}) }); } catch (err) { return toast(err.message); }
    toast(reply ? 'Reply added' : status === 'resolved' ? 'Resolved' : 'Reopened');
    if (redraw) redraw();
  };
  const acts = h('div', { class: 'acts' });
  const replyBtn = h('button', { type: 'button', onclick: () => {
    const input = h('input', { type: 'text', placeholder: 'A reply, for whoever applies this…', 'aria-label': 'Reply to this comment' });
    const form = h('form', { class: 'creply', onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) act(c.status, input.value); else input.focus(); },
      onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); form.replaceWith(acts); replyBtn.focus(); } } },
      input, h('button', { type: 'submit' }, 'Reply'), h('button', { type: 'button', onclick: () => { form.replaceWith(acts); replyBtn.focus(); } }, 'Cancel'));
    acts.replaceWith(form);
    input.focus();
  } }, 'Reply');
  append(acts, [c.status === 'open' ? h('button', { type: 'button', onclick: () => act('resolved') }, 'Mark resolved') : h('button', { type: 'button', onclick: () => act('open') }, 'Reopen'), replyBtn]);
  return h('div', { class: `comment ${c.status}`, id: `c-${c.id}` },
    h('div', { class: 'meta' }, h('b', null, c.user), c.at, h('span', { class: `status ${c.status === 'open' ? 'todo' : 'current'}` }, h('span', { class: 'ic' }, c.status === 'open' ? '○' : '✓'), c.status),
      opts.showPage ? h('a', { href: `#/${c.page}?c=${encodeURIComponent(c.id)}`, title: c.on === 'page' ? 'Open the page' : 'Open the page at what this is about' }, c.title, c.on === 'page' ? null : ' ↗') : null),
    commentAbout(c, opts.about, opts.onQuote),
    h('div', { class: 'body md', html: mdBlock(c.text) }),
    c.replies.map((r) => h('div', { class: 'reply' }, r)),
    acts);
}
function commentForm(pageId, redraw) {
  const ta = h('textarea', { placeholder: 'A correction, missing context, a question for the next ingest…', 'aria-label': 'New comment' });
  const btn = h('button', { type: 'submit', class: 'primary' }, 'Add comment');
  return h('form', { class: 'cform', onsubmit: async (e) => {
    e.preventDefault();
    if (!ta.value.trim()) return;
    btn.disabled = true;
    try { await post('/api/comments', { page: pageId, text: ta.value }); ta.value = ''; toast('Comment saved'); redraw(); }
    catch (err) { toast(err.message); }
    btn.disabled = false;
  } }, ta, h('div', { class: 'row' }, btn));
}

// A small form for a comment on one thing (target: what the server keeps about it), put into `into`, a
// .lcomments under the line, the record or the passage. done(saved) when it closes.
function inlineComment({ pageId, target, what, quote = null, into, opener = null, done = null }) {
  const open = into.querySelector(':scope > .cinline textarea');
  if (open) return open.focus();
  const ta = h('textarea', { rows: 2, placeholder: 'A correction, or what an agent should know about it…', 'aria-label': `Comment on ${what}` });
  const btn = h('button', { type: 'submit', class: 'primary' }, 'Add comment');
  const close = (saved) => { form.remove(); if (!saved && opener && opener.isConnected) opener.focus({ preventScroll: true }); if (done) done(saved); };
  const form = h('form', { class: 'cform cinline',
    onsubmit: async (e) => {
      e.preventDefault();
      if (!ta.value.trim()) return ta.focus();
      btn.disabled = true;
      try { await post('/api/comments', { page: pageId, text: ta.value, target }); } catch (err) { btn.disabled = false; return toast(err.message); }
      toast('Comment saved'); refreshCommentCount(); close(true);
    },
    onkeydown: (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(false); }   // (not the drawer it may be in)
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit();
    } },
    h('div', { class: 'cabout' }, `A comment on ${what}`), quote ? h('blockquote', { class: 'qquote' }, quote) : null, ta,
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => close(false) }, 'Cancel'), btn));
  into.append(form);
  ta.focus({ preventScroll: true });
  form.scrollIntoView({ block: 'nearest' });
}

// One comment brought into view and lit for a moment (scope: the drawer's body for one under a record)
function flashComment(id, scope = document) {
  const el = scope.querySelector(`#c-${CSS.escape(id)}`);
  if (!el) return;
  for (let d = el.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// ---- passages: the words of a page's text a comment quotes ----
// A page's text that can be quoted carries the page's id (quotable()). The words of a block are its text without
// the app's own additions (buttons, link previews, the comments under a line), runs of whitespace as one space;
// a quote is found again as the same run of words, so it holds through links and bold.
const quotable = (pageId, el) => { el.dataset.cq = pageId; return el; };
const NOT_WORDS = '.comment, .question, .cform, .lcomments, .lp, .srcline, .qflag, .cflag, button, textarea, input, select';
const BLOCKS = 'li, p, td, th, blockquote, h1, h2, h3, h4, h5, h6, pre, dd, dt';

// -> { flat: the block's words, at: for each character of flat, the text node and offset it came from }
function flatWords(block) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest(NOT_WORDS) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  let flat = '';
  const at = [];
  while (walker.nextNode()) {
    const n = walker.currentNode, s = n.nodeValue;
    for (let i = 0; i < s.length; i++) {
      if (/\s/.test(s[i])) { if (flat && !flat.endsWith(' ')) { flat += ' '; at.push([n, i]); } } else { flat += s[i]; at.push([n, i]); }
    }
  }
  return { flat, at };
}
// Where a quote is in a block: [[text node, from, to]] in document order, or null
function findWords(block, quote) {
  const { flat, at } = flatWords(block);
  const want = String(quote).replace(/\s+/g, ' ').trim();
  if (!want) return null;
  let i = flat.indexOf(want);
  if (i < 0) i = flat.toLowerCase().indexOf(want.toLowerCase());
  if (i < 0) return null;
  const out = [];
  for (const [n, k] of at.slice(i, i + want.length)) {
    const last = out[out.length - 1];
    if (last && last[0] === n) last[2] = k + 1; else out.push([n, k, k + 1]);
  }
  return out;
}
// Marks a comment's quoted words in a block, with a flag after them that leads to the comment. -> whether found
function markPassage(block, c, cls = '') {
  const hit = block && findWords(block, c.target.quote);
  if (!hit) return false;
  let end = null;
  for (const [node, from, to] of hit.reverse()) {   // from the last node back, so earlier offsets still hold
    const r = document.createRange();
    r.setStart(node, from); r.setEnd(node, to);
    const m = h('mark', { class: `cmark ${cls}`.trim(), dataset: { c: c.id } });
    r.surroundContents(m);
    end = end || m;
  }
  end.after(h('button', { type: 'button', class: `cflag ${cls}`.trim(), title: 'A comment on these words', 'aria-label': 'Go to the comment on these words',
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); flashComment(c.id); } }, '…'));
  return true;
}
// The page card's open comments that quote words (and aren't shown under a line): marked in the page's text
function markPassages(pageId, comments) {
  const roots = [...document.querySelectorAll('[data-cq]')].filter((r) => r.dataset.cq === pageId);
  for (const root of roots) {
    for (const m of root.querySelectorAll('mark.cmark.page')) m.replaceWith(...m.childNodes);
    for (const f of root.querySelectorAll('.cflag.page')) f.remove();
    root.normalize();
  }
  for (const c of comments) {
    if (c.status !== 'open' || !c.target || !c.target.quote) continue;
    const start = c.target.quote.slice(0, 24).toLowerCase();
    let found = false;
    for (const root of roots) {
      // the smallest block that holds the words
      const blocks = [...root.querySelectorAll(BLOCKS)].filter((b) => !b.closest(NOT_WORDS) && b.textContent.replace(/\s+/g, ' ').toLowerCase().includes(start));
      for (const b of blocks.filter((x) => !blocks.some((o) => o !== x && x.contains(o)))) if ((found = markPassage(b, c, 'page'))) break;
      if (found || (found = markPassage(root, c, 'page'))) break;
    }
    if (!found) document.getElementById(`c-${c.id}`)?.querySelector('.qquote.link')?.after(h('div', { class: 'cabout' }, 'These words are no longer on the page.'));
  }
}
// A comment's quoted words brought into view and lit
function showPassage(c) {
  const marks = [...document.querySelectorAll(`mark.cmark[data-c="${CSS.escape(c.id)}"]`)];
  if (!marks.length) return toast('Those words aren’t on the page any more');
  for (let d = marks[0].closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
  marks[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
  for (const m of marks) { m.classList.remove('flash'); void m.offsetWidth; m.classList.add('flash'); }
}

// "Comment on this" beside words the reader selects in a page's text. A passage stays inside the block it starts
// in (a paragraph, a bullet, a table cell; on a day, one line's text), and is at most 300 characters.
function selectedPassage() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || drawer.open) return null;
  const range = sel.getRangeAt(0);
  const el = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const root = el && el.closest('[data-cq]');
  if (!root || el.closest(NOT_WORDS)) return null;
  const line = el.closest('li[data-ev]');
  const block = line ? el.closest('.txt') : el.closest(BLOCKS);
  if (!block || !root.contains(block)) return null;
  const { flat, at } = flatWords(block);
  let quote = '';
  at.forEach(([n, i], k) => { if (range.comparePoint(n, i) === 0 && range.comparePoint(n, i + 1) === 0) quote += flat[k]; });
  quote = quote.trim().slice(0, 300).trim();
  if (quote.length < 3) return null;
  const r = range.getBoundingClientRect(), b = block.getBoundingClientRect();
  return { pageId: root.dataset.cq, block, line, quote, x: Math.max(r.left, b.left), y: Math.min(r.bottom, b.bottom) };
}
const selc = h('button', { id: 'selc', type: 'button', hidden: true }, 'Comment on this');
selc.addEventListener('pointerdown', (e) => e.preventDefault());   // pressing it doesn't drop the selection
selc.addEventListener('click', () => { const p = selc.passage; hideSelc(); if (p) { window.getSelection().removeAllRanges(); commentOnPassage(p); } });
function hideSelc() { selc.hidden = true; selc.passage = null; }
let selTimer = null;
function onSelection() {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => {
    const p = selectedPassage();
    if (!p) { if (document.activeElement !== selc) hideSelc(); return; }
    selc.passage = p; selc.hidden = false;
    // under the selection's last line (lower where a finger's selection handles hang), kept on the screen
    const w = selc.offsetWidth, room = document.documentElement.clientWidth;
    selc.style.left = `${Math.max(8, Math.min(p.x + scrollX, scrollX + room - w - 8))}px`;
    selc.style.top = `${p.y + scrollY + (matchMedia('(hover: none)').matches ? 30 : 6)}px`;
  }, 200);
}
function commentOnPassage(p) {
  const card = document.getElementById('comments');
  const reload = (saved) => { if (saved && card && card.reload) card.reload(); };
  if (p.line) {
    // words in a day's line: the comment goes under the line, like one on the whole line
    return inlineComment({ pageId: p.pageId, target: { line: { text: p.line.dataset.line, origin: p.line.dataset.origin || undefined }, quote: p.quote }, what: 'these words in the line', quote: p.quote,
      into: p.line.querySelector(':scope > .lcomments'), done: reload });
  }
  // elsewhere: a form right under the paragraph, bullet or table the words are in
  const into = h('div', { class: 'lcomments passage' });
  if (p.block.matches('td, th')) p.block.closest('table').after(into); else if (p.block.matches('li, dd')) p.block.append(into); else p.block.after(into);
  inlineComment({ pageId: p.pageId, target: { quote: p.quote }, what: 'these words', quote: p.quote, into, done: (saved) => { into.remove(); reload(saved); } });
}
async function refreshCommentCount() {
  try {
    const { comments } = await api('/api/comments');
    const open = comments.filter((c) => c.status === 'open').length;
    const a = $('#nav a[data-route="comments"]');
    replace(a, 'Comments', open ? h('span', { class: 'n' }, open) : null);
  } catch {}
}
async function viewComments(params) {
  setNav('comments'); setTitle('Comments');
  let { comments, file } = await load('/api/comments');
  let filter = params.get('show') || 'open';
  const list = h('div'), chips = h('div', { class: 'chips', style: 'margin-bottom:12px' });
  // resolving or reopening one re-reads the list in place (it used to reload the whole app)
  const changed = async () => { ({ comments } = await api('/api/comments')); refreshCommentCount(); draw(); };
  const chip = (k, label) => h('button', { type: 'button', class: `chip ${filter === k ? 'on' : ''}`, 'aria-pressed': filter === k ? 'true' : 'false', onclick: () => { filter = k; setHash(`#/comments?show=${k}`); draw(); } }, label, h('span', { class: 'n' }, k === 'all' ? comments.length : comments.filter((c) => c.status === k).length));
  const draw = () => {
    const shown = comments.filter((c) => filter === 'all' || c.status === filter);
    replace(chips, chip('open', 'open'), chip('resolved', 'resolved'), chip('all', 'all'));
    replace(list, shown.length ? shown.map((c) => commentRow(c, changed, { showPage: true, about: 'full' })) : h('div', { class: 'empty' }, filter === 'open' ? 'No open comments.' : 'Nothing here.'));
  };
  draw();
  setView(
    h('div', { class: 'pnav' }, h('h1', null, 'Comments', h('span', { class: 'sub' }, `corrections and context left by readers · stored in ${file}`))),
    chips, h('div', { class: 'card' }, list));
}

// Questions ---------------------------------------------------------------------------------------------------
// What agents weren't sure of (scripts/ask.js, stored in meta/questions.md). #/questions lists them; each opens on
// the page it's about (#/d/2019-06-09?q=<id>), where the line it quotes is marked and it can be answered in place.

const Q_STATUS = { open: ['○', 'todo'], answered: ['●', 'stale'], resolved: ['✓', 'current'], dropped: ['–', 'sparse'] };
const qHref = (q) => `#/${q.page}?q=${encodeURIComponent(q.id)}`;
const norm = (s) => String(s || '').toLowerCase().replace(/[*_`#>\[\]()]/g, '').replace(/\s+/g, ' ').trim();

// One question with its answer form. opts: { showPage, onChange(q), next() → the next open question or null }
function questionCard(q, opts = {}) {
  const card = h('div', { class: `question ${q.status}`, id: `q-${q.id}` });
  let editing = q.status === 'open';
  const draw = () => {
    const [ic, cls] = Q_STATUS[q.status] || Q_STATUS.open;
    const ta = h('textarea', { placeholder: 'Your answer, or what the agent should know…', 'aria-label': 'Answer', rows: 2 });
    if (q.answer && editing) ta.value = q.answer;
    const send = async (text) => {
      if (!String(text).trim()) return ta.focus();
      try {
        const r = await post('/api/questions/answer', { id: q.id, answer: text });
        Object.assign(q, r.question); editing = false; draw(); refreshQuestionCount(); refreshUpkeepCount(); opts.onChange?.(q);
      } catch (err) { toast(err.message); }
    };
    const setStatus = async (status) => {
      try { const r = await post('/api/questions/status', { id: q.id, status }); Object.assign(q, r.question); editing = status === 'open'; draw(); refreshQuestionCount(); refreshUpkeepCount(); opts.onChange?.(q); }
      catch (err) { toast(err.message); }
    };
    const next = q.status !== 'open' && opts.next ? opts.next() : null;
    replace(card,
      h('div', { class: 'meta' },
        h('span', { class: `status ${cls}` }, h('span', { class: 'ic' }, ic), q.status),
        opts.showPage ? h('a', { href: qHref(q), title: 'Open it on its page' }, q.title, ' ↗') : null,
        q.batch ? h('span', { class: 'chip small' }, q.batch) : null,
        h('span', null, `asked ${q.asked}${q.by ? ` by ${q.by}` : ''}`)),
      q.photos.length ? h('div', { class: 'qphotos' }, q.photos.map((id, i) => h('div', { class: 'qphoto' },
        h('button', { type: 'button', class: 'pthumb', title: 'Look closer', onclick: () => lightbox(q.photos.map((p) => ({ id: p })), i, opts.web || '', { showDate: true }) },
          h('img', { src: `/api/photos/thumb/${id}`, alt: '', loading: 'lazy' })),
        photoNote(id)))) : null,
      q.quote ? h('blockquote', { class: `qquote${opts.onQuote ? ' link' : ''}`, html: mdInline(q.quote), title: opts.onQuote ? 'Show it on the page' : null, onclick: opts.onQuote ? () => opts.onQuote(q) : null }) : null,
      h('div', { class: 'body md', html: mdBlock(q.text) }),
      q.answer !== null && !editing ? h('div', { class: 'qanswer' }, h('span', { class: 'muted small' }, `${q.answeredBy}, ${q.answeredAt}`), h('div', { class: 'md', html: mdBlock(q.answer) })) : null,
      q.applied.map((a) => h('div', { class: 'reply' }, a)),
      editing ? h('form', { class: 'cform', onsubmit: (e) => { e.preventDefault(); send(ta.value); } },
        q.options.length ? h('div', { class: 'chips' }, q.options.map((o) => h('button', { type: 'button', class: 'chip', onclick: () => send(o) }, o))) : null,
        ta,
        h('div', { class: 'row' },
          h('button', { type: 'button', title: 'Leave it for now', onclick: () => send("Don't know") }, 'Don’t know'),
          q.status === 'open' ? h('button', { type: 'button', title: 'Not worth answering', onclick: () => setStatus('dropped') }, 'Drop') : h('button', { type: 'button', onclick: () => { editing = false; draw(); } }, 'Cancel'),
          h('button', { type: 'submit', class: 'primary' }, 'Answer')))
        : h('div', { class: 'acts' },
          q.status === 'answered' ? h('button', { type: 'button', onclick: () => { editing = true; draw(); } }, 'Change answer') : null,
          q.status === 'dropped' || q.status === 'resolved' ? h('button', { type: 'button', onclick: () => setStatus('open') }, 'Reopen') : null,
          next ? h('a', { class: 'chip', href: qHref(next) }, 'Next question →') : null));
    linkify(card, { dates: true, people: true });
    if (editing && opts.focus) setTimeout(() => ta.focus({ preventScroll: true }), 30);
  };
  draw();
  return card;
}

// What's recorded about a photo a question is about (its caption, people and date), filled in when it arrives.
const photoNotes = new Map();
function photoNote(id) {
  const el = h('div', { class: 'cap' });
  if (!photoNotes.has(id)) photoNotes.set(id, api(`/api/photos/asset/${id}`).catch(() => null));
  photoNotes.get(id).then((p) => {
    if (!p) return;
    replace(el, p.date ? h('div', { class: 'muted small' }, h('a', { href: `#/d/${p.date}` }, shortDate(p.date)), p.time ? ` ${p.time}` : '', p.name ? ` · ${p.name}` : '') : null,
      p.caption ? h('div', null, p.caption) : h('div', { class: 'muted' }, 'No caption yet.'),
      p.people.length ? h('div', { class: 'muted small' }, 'People: ', p.people.join(', ')) : null);
  });
  return el;
}

// The quoted line on the page: the smallest block in the page content whose text holds the quote.
function markQuote(q, scroll) {
  const want = norm(q.quote).slice(0, 80);
  if (!want) return null;
  const cands = [...$('#view').querySelectorAll('li, p, td, blockquote')].filter((el) => !el.closest('.question, .qsection') && norm(el.textContent).includes(want));
  const el = cands.filter((c) => !cands.some((o) => o !== c && c.contains(o)))[0];
  if (!el) return null;
  el.classList.add('qmark');
  if (!el.querySelector('.qflag')) el.append(h('a', { class: 'qflag', href: qHref(q), title: 'A question about this line', onclick: (e) => { e.preventDefault(); $(`#q-${CSS.escape(q.id)}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, '?'));
  if (scroll) { el.closest('details')?.setAttribute('open', ''); el.classList.add('flash'); }
  return el;
}

// The questions about a page, shown on it; hidden when there are none still waiting.
function questionsSection(pageId) {
  const wrap = h('div', { class: 'card section qsection', hidden: true });
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('q');
  api('/api/questions').then((r) => {
    if (state.pageId !== pageId && !location.hash.startsWith(`#/${pageId}`)) return;
    const mine = r.questions.filter((q) => q.page === pageId && (q.status === 'open' || q.status === 'answered' || q.id === want));
    if (!mine.length) return;
    const openList = r.questions.filter((q) => q.status === 'open');
    const next = (q) => () => openList.find((x) => x.id !== q.id && x.status === 'open') || null;
    const marked = new Map();
    const onQuote = (q) => { const el = marked.get(q.id); if (!el) return toast('That line isn’t on the page any more'); el.closest('details')?.setAttribute('open', ''); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); };
    replace(wrap, h('h3', null, 'Questions', h('span', { class: 'muted', style: 'font-weight:400' }, ` ${mine.length}`), h('a', { class: 'small', style: 'margin-left:auto;font-weight:400', href: '#/questions' }, 'all questions')),
      mine.map((q) => questionCard(q, { web: r.web, next: next(q), focus: q.id === want, onQuote, onChange: (x) => { const o = openList.find((y) => y.id === x.id); if (o) o.status = x.status; } })));
    wrap.hidden = false;
    for (const q of mine) { const el = markQuote(q, q.id === want); if (el) marked.set(q.id, el); }
    if (want) $(`#q-${CSS.escape(want)}`)?.scrollIntoView({ block: 'start' });
  }).catch(() => {});
  return wrap;
}

async function refreshQuestionCount() {
  try {
    const { counts } = await api('/api/questions');
    replace($('#nav a[data-route="questions"]'), 'Questions', counts.open ? h('span', { class: 'n' }, counts.open) : null);
  } catch {}
}

async function viewQuestions(params) {
  setNav('questions'); setTitle('Questions');
  const r = await load('/api/questions');
  let filter = params.get('show') || 'open', batch = params.get('batch') || '';
  const batches = [...new Set(r.questions.map((q) => q.batch).filter(Boolean))];
  const list = h('div'), chips = h('div', { class: 'chips', style: 'margin-bottom:12px' });
  const shown = () => r.questions.filter((q) => (filter === 'all' || q.status === filter) && (!batch || q.batch === batch));
  const url = () => { const p = new URLSearchParams(); if (filter !== 'open') p.set('show', filter); if (batch) p.set('batch', batch); setHash(`#/questions${p.toString() ? `?${p}` : ''}`); };
  const drawChips = () => {
    const n = (s) => r.questions.filter((q) => (s === 'all' || q.status === s) && (!batch || q.batch === batch)).length;
    replace(chips, ['open', 'answered', 'resolved', 'dropped', 'all'].map((k) => h('button', { type: 'button', class: `chip ${filter === k ? 'on' : ''}`, onclick: () => { filter = k; url(); draw(); } }, k, h('span', { class: 'n' }, n(k)))),
      batches.length > 1 ? h('select', { 'aria-label': 'Batch', onchange: (e) => { batch = e.target.value; url(); draw(); } },
        h('option', { value: '' }, 'every batch'), batches.map((b) => h('option', { value: b, selected: b === batch }, b))) : null);
  };
  const draw = () => {
    drawChips();
    const qs = shown();
    replace(list, qs.length ? qs.map((q) => questionCard(q, { showPage: true, web: r.web, onChange: drawChips }))
      : h('div', { class: 'empty' }, filter === 'open' ? 'No open questions.' : 'Nothing here.'));
  };
  draw();
  setView(
    h('div', { class: 'pnav' }, h('h1', null, 'Questions', h('span', { class: 'sub' }, `what agents weren't sure of · answer here, or open one on its page · stored in ${r.file}`))),
    chips, h('div', { class: 'card' }, list));
}

// Upkeep ------------------------------------------------------------------------------------------------------
// What keeps the archive current (the kit's scripts/lib/upkeep.js): exports due for a fresh copy, ones asked for and
// not yet arrived, what the kit fetches by itself on a schedule, and the owner's own reminders. The page is ordered
// by who has to act. Every action answers with the whole picture again, so the page and the menu's count redraw
// from that without asking twice.

const everyText = (n) => (!n ? 'one-off' : n === 1 ? 'every day' : n === 7 ? 'every week' : n === 365 ? 'every year' : `every ${fmtNum(n)} days`);
const agoText = (n) => (n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${fmtNum(n)} days ago`);
const listText = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const localDay = (iso) => { const d = new Date(iso); return isNaN(d) ? null : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
// An ISO time as the reader's own date and clock time
function whenText(iso) {
  const d = new Date(iso);
  return isNaN(d) ? String(iso || '') : `${shortDate(localDay(iso))} at ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function setUpkeepCount(n) { const a = $('#nav a[data-route="upkeep"]'); if (a) replace(a, 'Upkeep', n ? h('span', { class: 'n' }, n) : null); }
async function refreshUpkeepCount() { try { setUpkeepCount((await api('/api/upkeep')).count); } catch {} }
// The clipboard needs HTTPS or localhost; elsewhere the text is selected, ready to copy by hand.
async function copyText(text, el) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch {
    const r = document.createRange(); r.selectNodeContents(el);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    toast('Selected: copy it with Ctrl+C');
  }
}

async function viewUpkeep() {
  setNav('upkeep'); setTitle('Upkeep');
  let u = await load('/api/upkeep');
  setUpkeepCount(u.count);
  const body = h('div', { class: 'upkeep' });
  const open = { fine: false, off: false };   // the two folded sections stay as the reader left them
  let next = null;                            // after an export arrives: { name, then, cleared }, shown until dismissed
  let busy = false;
  // done(u) runs once the answer is in, before the redraw; it may return a line for the toast.
  const send = async (path, payload, done) => {
    if (busy) return;
    busy = true;
    try {
      u = await post(path, payload);
      setUpkeepCount(u.count);
      const msg = done?.(u);
      draw();
      if (msg) toast(msg);
    } catch (err) { toast(err.message); }
    busy = false;
  };
  const act = (e, action, done, more) => send('/api/upkeep', { id: e.id, action, ...more }, done);
  const task = (payload, done) => send('/api/upkeep/task', payload, done);
  const fresh = (e) => u.exports.find((x) => x.id === e.id) || {};

  const num = (x) => h('span', { class: 'muted', style: 'font-weight:400' }, ` ${fmtNum(x)}`);
  const mark = (cls, ic, text, title) => h('span', { class: `status ${cls}`, title }, h('span', { class: 'ic', 'aria-hidden': 'true' }, ic), text);
  const btn = (label, onclick, cls, title) => h('button', { type: 'button', class: cls, title, onclick }, label);
  const day = (d) => (state.dateSet.has(d) ? h('a', { href: `#/d/${d}` }, shortDate(d)) : shortDate(d));
  const dots = (parts) => parts.filter(Boolean).flatMap((p, i) => (i ? [' · ', p] : [p]));
  const fetched = (e) => (e.fetched ? `last fetched ${shortDate(e.fetched)}` : null);
  const through = (e) => (e.through ? ['timeline has it through ', day(e.through)] : null);

  const requested = (e) => act(e, 'requested', () => `${e.name}: marked as requested`);
  const snooze = (e) => act(e, 'snooze', () => `Snoozed until ${shortDate(fresh(e).snoozed)}; it's under Up to date`, { days: 14 });
  const unsnooze = (e) => act(e, 'unsnooze', () => 'Unsnoozed');
  const untrack = (e) => act(e, 'off', () => `${e.name} is no longer tracked; it's under Not collected`);
  // "It's here" (or "Done" for something copied by hand): clears the waiting state and says what to run next. Whether
  // it then counts as up to date is decided by the dates of the files, not by this.
  const arrived = (e) => act(e, 'arrived', () => {
    const st = fresh(e).status;
    next = { name: e.name, then: e.then || [], cleared: st !== 'due' && st !== 'never', show: true };
  });

  const exportRow = (e, where) => {
    const row = h('div', { class: 'upk' });
    let noting = false;
    const head = (...marks) => h('div', { class: 'upk-head' }, h('b', null, e.name), marks);
    // data-lp: an export page isn't a shared link, so it gets no link preview
    const page = () => (e.url ? h('a', { class: 'chip', href: e.url, target: '_blank', rel: 'noopener', dataset: { lp: '1' } }, 'Open export page ↗') : null);
    const how = (quiet) => (e.how ? h('div', { class: quiet ? 'muted small' : 'upk-how' }, e.how) : null);
    const note = () => {
      if (!noting) return e.note ? h('div', { class: 'upk-note' }, e.note) : null;
      const input = h('input', { type: 'text', value: e.note, maxlength: 500, placeholder: 'A note to yourself about this one', 'aria-label': `Note for ${e.name}` });
      setTimeout(() => input.focus(), 30);
      return h('form', { class: 'upk-noteform', onsubmit: (ev) => { ev.preventDefault(); act(e, 'note', () => (input.value.trim() ? 'Note saved' : 'Note cleared'), { note: input.value }); } },
        input, h('button', { type: 'submit' }, 'Save'), btn('Cancel', () => { noting = false; paint(); }));
    };
    const noteBtn = () => (noting ? null : btn(e.note ? 'Edit note' : 'Add a note', () => { noting = true; paint(); }, 'quiet'));
    const acts = (...items) => (items.some(Boolean) ? h('div', { class: 'upk-acts' }, items) : null);
    // brief: under a line that already says when it last ran
    const why = (brief) => (e.status === 'blocked' ? h('div', { class: 'upk-how' }, `Can’t run yet: ${e.blocked}`)
      : e.status === 'failed' ? h('div', { class: 'upk-how' }, brief ? `Failed${e.lastRun?.summary ? `: ${e.lastRun.summary}` : '.'}` : `The last run${e.lastRun?.at ? ` (${whenText(e.lastRun.at)})` : ''} failed${e.lastRun?.summary ? `: ${e.lastRun.summary}` : '.'}`) : null);
    const parts = {
      // waiting on the owner: ask the service for it, or copy it over
      due: () => [
        head(mark('todo', '○', e.overdue ? `${plural(e.overdue, 'day')} overdue` : e.overdue === 0 ? 'due today' : 'due')),
        h('div', { class: 'muted small' }, dots([fetched(e), through(e), e.every ? everyText(e.every) : null])),
        how(),
        e.sources.length ? h('div', { class: 'chips' }, e.sources.map((s) => h('span', { class: 'chip small' }, s))) : null,
        note(),
        acts(page(),
          e.by === 'request' ? btn('I’ve requested it', () => requested(e), 'primary') : btn('Done', () => arrived(e), 'primary', 'The new files are in place'),
          btn('Snooze 2 weeks', () => snooze(e)), noteBtn(), btn('Don’t track', () => untrack(e), 'quiet'))],
      // a scheduled job that can't run or didn't work: snooze it while the cause is known, or stop tracking it
      broken: () => [
        head(e.status === 'failed' ? mark('failed', '✕', 'failed') : mark('todo', '!', 'can’t run')),
        why(), how(true),
        acts(btn('Snooze 2 weeks', () => snooze(e)), btn('Don’t track', () => untrack(e), 'quiet'))],
      waiting: () => {
        const late = e.waited > (e.arrives ?? 14) * 2 + 3;   // well past the usual wait (a month when that isn't known)
        return [
          head(late ? mark('stale', '▲', 'worth checking') : mark('waiting', '…', 'waiting')),
          h('div', { class: 'muted small' }, `requested ${agoText(e.waited)}`, e.arrives ? ` (usually takes about ${plural(e.arrives, 'day')})` : ''),
          late ? h('div', { class: 'upk-how' }, 'That’s longer than usual. Look for the download link in your mail, or open the export page in case the request lapsed.') : null,
          how(), note(),
          acts(page(), btn('It’s here', () => arrived(e), 'primary', 'It’s downloaded and unzipped'), btn('I didn’t request it', () => act(e, 'arrived', () => 'Cleared')), noteBtn())];
      },
      // what the kit fetches by itself
      auto: () => [
        head(e.status === 'ok' ? mark('current', '✓', 'ok') : e.status === 'failed' ? mark('failed', '✕', 'failed') : e.status === 'blocked' ? mark('todo', '!', 'can’t run')
          : e.status === 'snoozed' ? mark('sparse', '–', `snoozed until ${shortDate(e.snoozed)}`) : mark('sparse', '○', 'due', 'It runs with the next scheduled run')),
        h('div', { class: 'muted small' }, dots([everyText(e.every), e.lastRun ? `last run ${whenText(e.lastRun.at)}` : fetched(e) || 'not run yet',
          e.status === 'due' ? 'due at the next run' : e.status === 'ok' && e.dueOn ? `next due ${shortDate(e.dueOn)}` : null])),
        e.status === 'blocked' || e.status === 'failed' ? why(true) : e.lastRun?.summary ? h('div', { class: 'muted small' }, e.lastRun.summary) : null,
        acts(e.status === 'snoozed' ? btn('Unsnooze', () => unsnooze(e)) : null)],
      fine: () => [
        head(e.status === 'snoozed' ? mark('sparse', '–', `snoozed until ${shortDate(e.snoozed)}`) : null),
        h('div', { class: 'muted small' }, dots([e.dueOn ? `${e.dueOn <= u.today ? 'due since' : 'next due'} ${shortDate(e.dueOn)}` : null, fetched(e), through(e), everyText(e.every)])),
        note(),
        acts(e.status === 'snoozed' ? btn('Unsnooze', () => unsnooze(e)) : null)],
      off: () => [
        head(e.status === 'off' ? mark('sparse', '–', 'not tracked') : mark('sparse', '○', 'never collected')),
        how(true),
        e.fetched ? h('div', { class: 'muted small' }, dots([fetched(e), through(e)])) : null,
        note(),
        e.status === 'off' ? (e.offInConfig ? h('div', { class: 'muted small' }, 'Switched off in soul-dox.config.js (upkeep.exports).') : acts(btn('Track again', () => act(e, 'on', () => `${e.name} is tracked again`))))
          : acts(page(), e.by === 'request' ? btn('I’ve requested it', () => requested(e)) : null, btn('Don’t track', () => untrack(e), 'quiet'))],
    };
    const paint = () => replace(row, parts[where]());
    paint();
    return row;
  };

  const taskRow = (t, needs) => {
    let armed = false;
    const remove = btn('Remove', () => {
      if (armed) return task({ action: 'remove', id: t.id }, () => 'Reminder removed');
      armed = true; remove.textContent = 'Really remove?';
      setTimeout(() => { armed = false; remove.textContent = 'Remove'; }, 4000);
    }, 'quiet');
    return h('div', { class: 'upk' },
      h('div', { class: 'upk-head' }, h('b', null, t.title), t.status === 'due' ? mark('todo', '○', t.overdue ? `${plural(t.overdue, 'day')} overdue` : 'due today') : null),
      h('div', { class: 'muted small' }, dots([needs ? 'your reminder' : null, t.due ? `due ${shortDate(t.due)}` : null, t.every ? `repeats ${everyText(t.every)}` : 'one time', t.done ? `last done ${shortDate(t.done)}` : null])),
      h('div', { class: 'upk-acts' },
        btn('Done', () => task({ action: 'done', id: t.id }, (r) => { const again = r.tasks.find((x) => x.id === t.id); return again ? `Done. Next due ${shortDate(again.due)}` : 'Done'; }), needs ? 'primary' : null),
        remove));
  };

  // The add form is made once, so what's typed in it survives a redraw.
  const title = h('input', { type: 'text', class: 'title', maxlength: 200, placeholder: 'Remind me to…', 'aria-label': 'New reminder' });
  const every = h('input', { type: 'number', min: 1, max: 3650, inputmode: 'numeric' });
  const due = h('input', { type: 'date' });
  const addForm = h('form', { class: 'upk-add', onsubmit: (ev) => {
    ev.preventDefault();
    if (!title.value.trim()) return title.focus();
    task({ action: 'add', title: title.value, every: every.value || undefined, due: due.value || undefined }, () => { title.value = ''; every.value = ''; due.value = ''; return 'Reminder added'; });
  } }, title, h('label', null, 'Repeat every', every, 'days'), h('label', null, 'Due', due), h('button', { type: 'submit', class: 'primary' }, 'Add reminder'));

  const nextCard = () => {
    if (!next) return null;
    const pre = next.then.length ? h('pre', null, next.then.join('\n')) : null;
    return h('div', { class: 'notable upk-next', tabindex: '-1' }, h('div', null,
      h('div', null, h('b', null, next.name), next.cleared ? ' is in.' : ' isn’t showing newer files yet, so it’s still listed as due. It clears by itself once they’re in place.',
        pre ? (next.cleared ? ' To bring it into the timeline, run:' : ' Then run:') : null),
      pre,
      h('div', { class: 'upk-acts' }, pre ? btn('Copy', () => copyText(next.then.join('\n'), pre)) : null, btn('Dismiss', () => { next = null; draw(); }))));
  };
  // A section that opens and closes in place: a real button inside the heading, the list under it.
  const fold = (key, label, rows) => {
    if (!rows.length) return null;
    const panel = h('div', { class: 'card', id: `upk-${key}`, hidden: !open[key] }, rows);
    const b = h('button', { type: 'button', class: 'upk-fold', 'aria-expanded': String(open[key]), 'aria-controls': panel.id, onclick: () => {
      open[key] = !open[key]; b.setAttribute('aria-expanded', String(open[key])); panel.hidden = !open[key];
    } }, h('span', { class: 'caret', 'aria-hidden': 'true' }, '▶'), label, num(rows.length));
    return h('div', { class: 'section' }, h('h2', null, b), panel);
  };
  const runLine = () => {
    const r = u.lastRun;
    if (!r) return h('p', { class: 'muted small upk-lead' }, 'No scheduled run has happened yet. ', h('code', null, 'scripts/install-upkeep.ps1'), ' sets one up.');
    const jobs = r.jobs || [], bad = jobs.filter((j) => !j.ok), ok = r.ok && !bad.length;
    const days = localDay(r.at) ? Math.round((parseDate(u.today) - parseDate(localDay(r.at))) / 864e5) : null;
    return h('p', { class: 'small upk-lead' }, mark(ok ? 'current' : 'failed', ok ? '✓' : '✕', ok ? 'ok' : 'failed'),
      ` Last scheduled run ${whenText(r.at)}${days === null ? '' : ` (${agoText(days)})`}: `,
      ok ? (jobs.length ? `${jobs.length === 1 ? 'its one job' : `all ${jobs.length} jobs`} ran.` : 'it ran.')
        : bad.length ? `${bad.length} of ${plural(jobs.length, 'job')} failed: ${listText(bad.map((j) => j.name || j.id))}.` : 'it failed.');
  };
  const agentLine = () => {
    const months = u.rollups.stale + u.rollups.todo;
    const items = [
      u.questions.answered ? h('a', { href: '#/questions?show=answered' }, plural(u.questions.answered, 'answered question')) : null,
      months ? h('a', { href: '#/sources' }, `${fmtNum(months)} stale or unwritten monthly ${months === 1 ? 'summary' : 'summaries'}`) : null,
      u.rollups.years ? h('a', { href: '#/sources' }, `${fmtNum(u.rollups.years)} yearly ${u.rollups.years === 1 ? 'summary' : 'summaries'}`) : null,
    ].filter(Boolean);
    if (!items.length) return 'Nothing is waiting for an agent.';
    const one = items.length === 1 && u.questions.answered + months + u.rollups.years === 1;
    return [items.flatMap((x, i) => (i ? [i === items.length - 1 ? ' and ' : ', ', x] : [x])), one ? ' is' : ' are', ' waiting for an agent.'];
  };

  const draw = () => {
    const ex = u.exports;
    const dueEx = ex.filter((e) => e.status === 'due' && e.by !== 'script').sort((a, b) => (b.overdue ?? -1) - (a.overdue ?? -1));
    const dueTasks = u.tasks.filter((t) => t.status === 'due').sort((a, b) => (b.overdue || 0) - (a.overdue || 0));
    const broken = ex.filter((e) => e.status === 'failed' || e.status === 'blocked');
    const waiting = ex.filter((e) => e.status === 'waiting').sort((a, b) => b.waited - a.waited);
    const auto = ex.filter((e) => e.by === 'script' && !['off', 'never', 'waiting'].includes(e.status));
    const when = (e) => e.snoozed || e.dueOn || '9999';
    const fine = ex.filter((e) => e.by !== 'script' && (e.status === 'ok' || e.status === 'snoozed')).sort((a, b) => when(a).localeCompare(when(b)));
    const off = ex.filter((e) => e.status === 'never' || e.status === 'off');
    const needs = dueEx.length + dueTasks.length + broken.length;
    replace(body,
      nextCard(),
      h('div', { class: 'section' }, h('h2', null, 'Needs you', needs ? num(needs) : null),
        needs ? h('div', { class: 'card' }, dueEx.map((e) => exportRow(e, 'due')), dueTasks.map((t) => taskRow(t, true)), broken.map((e) => exportRow(e, 'broken')))
          : h('div', { class: 'card empty' }, u.questions.open ? ['No exports or reminders need you right now, but ', h('a', { href: '#/questions' }, plural(u.questions.open, 'open question')), u.questions.open === 1 ? ' does.' : ' do.'] : 'Nothing needs you right now.')),
      waiting.length ? h('div', { class: 'section' }, h('h2', null, 'Waiting to arrive', num(waiting.length)), h('div', { class: 'card' }, waiting.map((e) => exportRow(e, 'waiting')))) : null,
      h('div', { class: 'section' }, h('h2', null, 'Questions and comments'),
        h('div', { class: 'card' },
          h('div', { class: 'chips' },
            h('a', { class: 'chip', href: '#/questions' }, 'Open questions', h('span', { class: 'n' }, fmtNum(u.questions.open))),
            h('a', { class: 'chip', href: '#/comments' }, 'Open comments', h('span', { class: 'n' }, fmtNum(u.comments.open)))),
          h('p', { class: 'muted small upk-agent' }, agentLine()))),
      h('div', { class: 'section' }, h('h2', null, 'Runs by itself', auto.length ? num(auto.length) : null), runLine(),
        auto.length ? h('div', { class: 'card' }, auto.map((e) => exportRow(e, 'auto'))) : null),
      h('div', { class: 'section' }, h('h2', null, 'Reminders', u.tasks.length ? num(u.tasks.length) : null),
        h('div', { class: 'card' },
          u.tasks.length ? [...u.tasks].sort((a, b) => String(a.due).localeCompare(String(b.due))).map((t) => taskRow(t, false))
            : h('div', { class: 'muted small' }, 'No reminders yet. Add anything you want to be nudged about: a backup to check, an export this page doesn’t know about.'),
          addForm)),
      fold('fine', 'Up to date', fine.map((e) => exportRow(e, 'fine'))),
      fold('off', 'Not collected', off.map((e) => exportRow(e, 'off'))));
    if (next?.show) { next.show = false; const el = $('.upk-next', body); el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); }
  };
  draw();
  setView(
    h('div', { class: 'pnav' }, h('h1', null, 'Upkeep', h('span', { class: 'sub' }, 'keeping the archive current · what’s waiting on you, and what runs by itself'))),
    body);
}

// Login -----------------------------------------------------------------------------------------------------

function showLogin() {
  setNav(null); setTitle('Locked');
  document.body.classList.add('locked');   // the menu and search do nothing until someone signs in
  const users = state.me?.users || [];
  const who = users.length > 1 ? h('select', { 'aria-label': 'Who are you' }, users.map((u) => h('option', { value: u, selected: u === store.get('user') }, u))) : null;
  const input = h('input', { type: 'password', placeholder: 'Passcode', autocomplete: 'current-password', 'aria-label': 'Passcode' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try {
      const r = await post('/api/login', { user: who ? who.value : undefined, passcode: input.value });
      store.set('user', r.user); location.reload();
    } catch (err) { toast(err.message === 'locked' ? 'Wrong passcode' : err.message); input.select(); }
  } }, who, input, h('button', { class: 'primary', type: 'submit' }, 'Unlock'));
  setView(h('div', { class: 'card login' }, h('h2', null, 'Soul Dox is locked'), h('p', { class: 'muted small' }, users.length > 1 ? 'Pick your name and enter your passcode.' : 'Enter the passcode.'), form));
  setTimeout(() => input.focus(), 50);
}

// Router ------------------------------------------------------------------------------------------------------

// Genetics --------------------------------------------------------------------------------------------------
// annotate-genome.js's findings, one row each, filtered and paged by the server; the summaries are docs.

async function viewGenetics(params) {
  setNav('genetics'); setTitle('Genetics');
  const source = params.get('source') || '', q = params.get('q') || '', strong = params.get('strong') === '1', page = Math.max(1, Number(params.get('page')) || 1);
  const d = await load(`/api/genetics?source=${encodeURIComponent(source)}&q=${encodeURIComponent(q)}&strong=${strong ? 1 : ''}&page=${page}`);
  const go = (over) => {
    const p = new URLSearchParams({ source, q, strong: strong ? '1' : '', page: '1', ...over });
    for (const [k, v] of [...p]) if (!v || (k === 'page' && v === '1')) p.delete(k);
    location.hash = `#/genetics${p.toString() ? `?${p}` : ''}`;
  };
  const head = h('div', { class: 'pnav' }, h('h1', null, 'Genetics', h('span', { class: 'sub' }, d.people.length ? `${d.people.join(', ')}'s raw DNA data, matched against ClinVar, PharmGKB and the GWAS Catalog` : '')));
  if (!d.people.length) return setView(head, h('div', { class: 'card empty' }, h('p', null, 'Nothing here yet: add config.genetics in soul-dox.config.js and run the kit’s annotate-genome.js.')));
  const docs = h('div', { class: 'card' },
    h('p', { style: 'margin:0 0 6px' }, h('a', { href: '#/doc/memory/genetics.md' }, 'The plain-language summary'), ' · ',
      h('a', { href: '#/doc/genetics/clinical.md' }, 'Clinical variants'), ' · ', h('a', { href: '#/doc/genetics/drug-response.md' }, 'Drug response'), ' · ',
      h('a', { href: '#/doc/genetics/traits.md' }, 'Trait associations'), ' · ', h('a', { href: '#/doc/genetics/README.md' }, 'How far to trust it')),
    h('p', { class: 'muted small', style: 'margin:0' }, 'Consumer chips call common variants well and rare ones poorly: confirm anything rare and serious with a clinical test. Drug genes like CYP2D6 need real pharmacogenetic typing. Trait associations are small nudges, and everyone carries plenty of “risk” alleles.'));
  const tabs = h('div', { class: 'chips' }, [['', 'All'], ['ClinVar', 'Clinical (ClinVar)'], ['PharmGKB', 'Drug response (PharmGKB)'], ['GWAS', 'Traits (GWAS Catalog)']].map(([k, label]) =>
    h('button', { type: 'button', class: `chip${k === source ? ' on' : ''}`, onclick: () => go({ source: k }) }, label, ' ', h('span', { class: 'muted' }, fmtNum(k ? d.counts[k] || 0 : Object.values(d.counts).reduce((a, b) => a + b, 0))))));
  const input = h('input', { type: 'search', placeholder: 'Gene, drug, trait or rsid (e.g. APOE, caffeine, migraine)…', value: q, style: 'min-width:min(420px,100%)', onkeydown: (e) => { if (e.key === 'Enter') go({ q: input.value.trim() }); } });
  const strongBox = h('label', { class: 'small', style: 'margin-left:12px' }, h('input', { type: 'checkbox', checked: strong, onchange: (e) => go({ strong: e.target.checked ? '1' : '' }) }), ' Stronger evidence only');
  const rows = d.rows.map((r) => h('tr', null,
    h('td', { class: 'small' }, r.source),
    h('td', null, h('b', null, r.gene || '—')),
    h('td', { class: 'small', style: 'white-space:nowrap' }, r.url ? h('a', { href: r.url, target: '_blank', rel: 'noopener' }, r.rsid) : r.rsid, ' ', h('code', null, r.genotype)),
    h('td', null, h('div', null, r.what), h('div', { class: 'muted small' }, r.label !== r.what ? r.label : null), h('div', { class: 'small' }, r.detail)),
    h('td', { class: 'small', style: 'white-space:nowrap' }, r.evidence)));
  const pages = Math.ceil(d.total / d.per);
  const pager = pages > 1 ? h('p', { class: 'small' },
    page > 1 ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); go({ page: String(page - 1) }); } }, '← Previous') : null,
    ` Page ${page} of ${fmtNum(pages)} `,
    page < pages ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); go({ page: String(page + 1) }); } }, 'Next →') : null) : null;
  setView(head, docs,
    h('div', { class: 'card' }, tabs, h('div', { style: 'margin:10px 0' }, input, strongBox),
      h('p', { class: 'muted small' }, `${fmtNum(d.total)} finding${d.total === 1 ? '' : 's'}${q ? ` matching “${q}”` : ''}. Sorted by source, then strongest evidence first.`),
      h('div', { style: 'overflow-x:auto' }, h('table', { class: 'plain' },
        h('thead', null, h('tr', null, h('th', null, 'Source'), h('th', null, 'Gene'), h('th', null, 'Variant'), h('th', null, 'Finding'), h('th', null, 'Evidence'))),
        h('tbody', null, rows))),
      pager));
}

async function router() {
  const hash = location.hash.replace(/^#\/?/, '');
  const [pathPart, query] = hash.split('?');
  const params = new URLSearchParams(query || '');
  const seg = pathPart.split('/').filter(Boolean);
  state.keys = null; state.pageId = null;
  state.seq++;
  hideSelc();
  // Back and forward return to where the reader was on that page; a link starts at the top.
  clearTimeout(scrollTimer);
  state.restoreY = (history.state && history.state.y) || 0;
  clearTimeout(readTimer); // leaving a page before the dwell time doesn't mark it read
  $('#view').classList.add('loading');
  try {
    if (!seg.length) return viewOverview();
    const [a, b] = seg;
    if (a === 'y' && /^\d{4}$/.test(b)) return await viewYear(b);
    if (a === 'm' && /^\d{4}-\d{2}$/.test(b)) return await viewMonth(b);
    if (a === 'd' && /^\d{4}-\d{2}-\d{2}$/.test(b)) return await viewDay(b);
    if (a === 'people') return await viewPeople();
    if (a === 'p' && b) return await viewPerson(b);
    if (a === 'orbit') return await viewOrbit(params);
    if (a === 'tags') return await viewTags(params);
    if (a === 'tag' && params.get('t')) return await viewTag(params.get('t'));
    if (a === 'review' && !b) return await viewReviews();
    if (a === 'review' && b) return await viewReview(b);
    if (a === 'sources') return await viewSources();
    if (a === 'search') return await viewSearch(params);
    if (a === 'docs') return await viewDocs();
    if (a === 'doc') return await viewDoc(seg.slice(1).join('/'));
    if (a === 'new') return await viewNew();
    if (a === 'comments') return await viewComments(params);
    if (a === 'questions') return await viewQuestions(params);
    if (a === 'upkeep') return await viewUpkeep();
    if (a === 'genetics') return await viewGenetics(params);
    setView(h('div', { class: 'card empty' }, h('h2', null, 'No such page'), h('p', null, h('a', { href: '#/' }, 'Back to the timeline'))));
  } catch (e) {
    if (e.message === 'locked' || e.message === 'stale') return;
    setView(h('div', { class: 'card empty' }, h('h2', null, e.message === 'Not found' ? 'Nothing recorded there' : 'That didn’t load'),
      e.message === 'Not found' ? null : h('p', null, e.message), h('p', null, h('a', { href: '#/' }, 'Back to the timeline'))));
  }
}

async function loadOverview() {
  const o = await api('/api/overview');
  state.overview = o;
  state.dateSet = new Set(o.dates);
  state.famSlot = new Map(o.families.slice(0, SLOTS).map((f, i) => [f.name, i + 1]));
  state.peopleMap = new Map();
  const pats = [];
  for (const p of o.peoplePatterns) for (const pat of p.patterns) { state.peopleMap.set(pat, p.slug); pats.push(pat); }
  pats.sort((a, b) => b.length - a.length);
  state.peopleRe = pats.length ? new RegExp(`(?<![\\w@/])(?:${pats.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w])`, 'g') : null;
}

// theme.js (loaded in <head>) puts the theme on <html>; this keeps the button in step with the reader's choice.
function applyTheme() {
  const t = window.souldoxTheme ? window.souldoxTheme.apply() : 'auto';
  $('#theme').title = `Theme: ${t} (click to change)`; $('#theme').setAttribute('aria-label', `Theme: ${t}. Change theme`); $('#theme').textContent = t === 'dark' ? '●' : t === 'light' ? '○' : '◐';
}

async function init() {
  applyTheme();   // /?theme=light|dark|auto#/… sets it from the address (theme.js)
  $('.skip').addEventListener('click', (e) => { e.preventDefault(); $('#view').focus(); });
  $('#theme').addEventListener('click', () => { const t = store.get('theme', 'auto'); store.set('theme', t === 'auto' ? 'dark' : t === 'dark' ? 'light' : 'auto'); applyTheme(); });
  $('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); location.hash = `#/search?q=${encodeURIComponent($('#q').value.trim())}`; });
  window.addEventListener('hashchange', () => { drawer.close(); router(); });
  $('#drawer-backdrop').addEventListener('click', () => drawer.close());
  document.body.append(selc);
  document.addEventListener('selectionchange', onSelection);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !selc.hidden) hideSelc();
    if (e.key === 'Escape' && drawer.open) { drawer.close(); return; }
    if (e.altKey || e.ctrlKey || e.metaKey || (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]'))) return;
    if (drawer.open) return;
    if (e.key === '/') { e.preventDefault(); $('#q').focus(); $('#q').select(); return; }
    if (e.key === 'n' && state.me?.user) { jumpUnread(); return; }
    if (!state.keys) return;
    if (e.key === 'ArrowLeft' && state.keys.prev) location.hash = state.keys.prev;
    if (e.key === 'ArrowRight' && state.keys.next) location.hash = state.keys.next;
  });
  // Installable as an app (needs HTTPS, e.g. via `tailscale serve`, or localhost).
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    const me = await api('/api/me');
    state.me = me;
    if (me.locked && !me.unlocked) return showLogin();
    $('#nav a[data-route="tags"]').hidden = me.photos === false;   // the tag pages need Immich
    if (me.locked) replace($('#who'), h('button', { type: 'button', title: 'Sign out', onclick: async () => { await post('/api/logout'); location.reload(); } }, me.user, ' ·  sign out'));
    await loadOverview();
    refreshCommentCount(); refreshQuestionCount();
    if (!location.hash.startsWith('#/upkeep')) refreshUpkeepCount();   // that page sets the count from its own data
    await router();
  } catch (e) {
    if (e.message !== 'locked') setView(h('div', { class: 'empty' }, `Could not load the archive: ${e.message}`));
  }
}
init();
