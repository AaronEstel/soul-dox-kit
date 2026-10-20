#!/usr/bin/env node
// Visits the links in the archive (day files, and every message and post source-dump.js prints) and saves what
// each one was into the data repo's links/ folder (see lib/links.js): title, site, description, publish date and
// the start of its text. A page that is gone, refuses the visit or redirected away is looked up in the Wayback
// Machine, taking the copy closest to the day the link was first shared. YouTube videos are read through
// YouTube's oEmbed endpoint. Links that might sign in, act or identify someone are never visited (lib/links.js).
//
// Polite: one request at a time per site with a pause between them, eight sites at once; the Wayback Machine gets
// one lookup every few seconds in its own lane, alongside the visits, and a pause of minutes when it says to slow
// down. Resumable: the store is saved as it goes, links already saved are skipped, and lookups the archive kept
// refusing stay pending for the next run.
//
// Usage: node scripts/fetch-links.js [--dry] [--limit N] [--retry]
//   --dry     count what would be visited, by site, and stop
//   --limit   visit at most N links this run
//   --retry   visit again the links that were blocked or timed out more than 30 days ago

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');
const { findPlugins, withPluginFlags, context: pluginContext, readRecords, dayOf } = require('./lib/plugins');
withPluginFlags();
const { linksIn, loadStore,saveStore, readPage, GONE, GENERIC, scrub, normalize, decode } = require('./lib/links');
const { messageChunks } = require('./lib/message-chunks');

const args = process.argv.slice(2);
const dry = args.includes('--dry'), retry = args.includes('--retry');
const limit = args.includes('--limit') ? +args[args.indexOf('--limit') + 1] : Infinity;
const WORKERS = 8, GAP = 1500, TODAY = new Date().toISOString().slice(0, 10);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── what the archive links to ──
async function collect() {
  const found = new Map();
  const note = ({ url, date, label }) => {
    const e = found.get(url) || { url, first: date, count: 0, from: new Set() };
    if (date && (!e.first || date < e.first)) e.first = date;
    e.count++;
    if (e.from.size < 6) e.from.add(label);
    found.set(url, e);
  };
  const DAILY = path.join(DATA, 'timeline', 'daily');
  for (const f of fs.readdirSync(DAILY).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))) {
    for (const line of fs.readFileSync(path.join(DAILY, f), 'utf8').split('\n')) {
      if (!line.startsWith('- ')) continue;
      const label = ((line.match(/\*\*([^*]+)\*\*/) || [])[1] || 'day entry').replace(/\s*\(\d+\)$/, '');
      linksIn(line.replace(/\s+—\s+\*Source:.*$/, ''), f.slice(0, 10), label).forEach(note);
    }
  }
  const passages = await messageChunks(DATA, (n, of) => process.stdout.write(`\rreading messages and posts: ${n}/${of} years`));
  process.stdout.write('\n');
  for (const p of passages) {
    const label = p.title.replace(/, \d{4}-\d{2}-\d{2}, \w+$/, '').replace(/^\d{4}-\d{2}-\d{2}, \w+: /, '');
    linksIn(p.text, p.date, label).forEach(note);
  }
  // source plugins that source-dump.js doesn't print: their records' links (dumped ones came in above)
  const ctx = pluginContext();
  for (const pl of findPlugins().values()) {
    if (pl.dump === 'thread' || pl.dump === 'posts' || (pl.detect && !pl.detect(ctx))) continue;
    for (const r of readRecords(pl, ctx)) for (const u of r.links || []) linksIn(u, dayOf(r), r.thread || pl.name || pl.id).forEach(note);
  }
  return found;
}

// ── fetching ──
const lanes = new Map();
function throttle(host, fn) {
  const key = /archive\.org$/.test(host) ? 'archive.org' : host.replace(/^www\./, '');
  const run = (lanes.get(key) || Promise.resolve()).then(async () => { try { return await fn(); } finally { await sleep(GAP); } });
  lanes.set(key, run.catch(() => {}));
  return run;
}

async function readCapped(res, max, type) {
  const chunks = [];
  let n = 0;
  for await (const c of res.body) { chunks.push(c); n += c.length; if (n > max) break; }
  const buf = Buffer.concat(chunks);
  const cs = (type.match(/charset=["']?([\w-]+)/i) || [])[1] || (buf.subarray(0, 4096).toString('latin1').match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
  try { return new TextDecoder(cs.toLowerCase()).decode(buf); } catch { return buf.toString('utf8'); }
}

// GET with redirects followed by hand, so a hop into a login page or a private address is refused. `pace` runs
// before each redirect hop (the Wayback Machine counts every request toward its limit).
async function get(url, accept = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', pace = null) {
  let cur = url;
  for (let hop = 0; hop < 6; hop++) {
    if (hop && pace) await pace();
    let res;
    try {
      res = await fetch(cur, { redirect: 'manual', headers: { 'user-agent': UA, accept, 'accept-language': 'en-US,en;q=0.8' }, signal: AbortSignal.timeout(20000) });
    } catch (e) { return { error: String(e.cause?.code || e.name || e.message), url: cur }; }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel().catch(() => {});
      let next;
      try { next = new URL(loc, cur).toString(); } catch { return { error: 'bad redirect', url: cur }; }
      if (!/^https:\/\/(web\.)?archive\.org\//.test(next) && !normalize(next)) return { refused: true, url: next };
      cur = next;
      continue;
    }
    const type = res.headers.get('content-type') || '';
    if (type && !/html|xml|json|text\/plain/i.test(type)) { await res.body?.cancel().catch(() => {}); return { status: res.status, url: cur, type, body: '' }; }
    try { return { status: res.status, url: cur, type, body: await readCapped(res, 3e6, type) }; } catch (e) { return { error: String(e.name || e.message), url: cur }; }
  }
  return { error: 'too many redirects', url: cur };
}

// Sites whose pages are an app shell or a bot wall, read through their oEmbed endpoints instead
const OEMBED = [
  { host: /(^|\.)youtube\.com$/, test: (u) => u.includes('/watch?v='), site: 'YouTube', what: 'A video', endpoint: (u) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u)}` },
  { host: /^open\.spotify\.com$/, site: 'Spotify', endpoint: (u) => `https://open.spotify.com/oembed?url=${encodeURIComponent(u)}` },
  { host: /(^|\.)reddit\.com$/, test: (u) => /\/comments\//.test(u), site: 'Reddit', what: 'A post', endpoint: (u) => `https://www.reddit.com/oembed?url=${encodeURIComponent(u)}` },
  { host: /(^|\.)vimeo\.com$/, site: 'Vimeo', what: 'A video', endpoint: (u) => `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(u)}` },
  { host: /(^|\.)soundcloud\.com$/, site: 'SoundCloud', what: 'A track', endpoint: (u) => `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(u)}` },
];
async function oembed(p, url) {
  const r = await get(p.endpoint(url), 'application/json');
  if (r.status === 200) {
    try {
      const j = JSON.parse(r.body);
      // Reddit leaves the title out and puts it in the embed's first link, with the subreddit after it
      const fromHtml = j.html && (j.html.match(/<a [^>]*>([^<]+)<\/a>/) || [])[1];
      const sub = j.html && (j.html.match(/reddit\.com\/(r\/[\w]+)/) || [])[1];
      const title = j.title || (fromHtml && decode(fromHtml));
      if (title) return { status: 'live', title, site: p.site, description: [j.author_name && p.what && `${p.what} by ${j.author_name}`, sub && `in ${sub}`].filter(Boolean).join(' ') || null, via: 'oembed' };
    } catch { /* fall through */ }
  }
  // 404: removed. 401/403: it exists but won't embed (YouTube says this for videos with embedding turned off),
  // so read the page itself
  if (r.status === 401 || r.status === 403) return { fallback: true };
  return { status: [400, 404].includes(r.status) ? 'dead' : 'blocked' };
}

// The Wayback Machine's capture nearest the day the link was first seen. web.archive.org redirects to the nearest
// capture itself, so a lookup is usually two requests, each followed by a 12-second gap (about five a minute;
// faster than that it answers 429). After a 429 the lane pauses 5, 10, 20, then 40 minutes and stays slowed until
// lookups succeed again. null when it kept refusing (the link stays pending for the next run), { none: true } when
// there is no usable copy.
const ARCHIVE_GAP = 12000;
let archivePause = 0, archiveLevel = 0;
async function wayback(url, first) {
  const ts = `${(first || '2010-01-01').replace(/-/g, '')}120000`;
  const pace = () => sleep(ARCHIVE_GAP * (1 + archiveLevel));
  for (let attempt = 0; attempt < 6; attempt++) {
    if (archivePause > Date.now()) await sleep(archivePause - Date.now());
    const page = await get(`https://web.archive.org/web/${ts}id_/${url}`, undefined, pace);
    await pace();
    if (page.status === 429 || page.status === 503 || page.error) {
      archiveLevel = Math.min(archiveLevel + 1, 4);
      archivePause = Date.now() + 5 * 60000 * 2 ** (archiveLevel - 1);
      continue;
    }
    archiveLevel = Math.max(0, archiveLevel - 1);
    if (page.status !== 200 || !page.body) return { none: true };
    const info = readPage(page.body);
    if ((!info.title && !info.excerpt) || (info.title && GONE.test(info.title))) return { none: true };
    const at = (page.url.match(/\/web\/(\d{14})id_\//) || [])[1] || ts;
    return { ...info, via: `wayback ${at}` };
  }
  return null;
}

// -> { status, final, title, ... } from the page itself; anything but a live page is queued for the archive
const DEAD_ERR = /ENOTFOUND|EAI_NONAME|ERR_INVALID_URL|ECONNREFUSED|CERT_HAS_EXPIRED|DEPTH_ZERO|SELF_SIGNED|ERR_TLS_CERT/;
async function visit(e) {
  const host = new URL(e.url).hostname;
  const p = OEMBED.find((o) => o.host.test(host) && (!o.test || o.test(e.url)));
  if (p) {
    const o = await throttle(host, () => oembed(p, e.url));
    if (!o.fallback) return o;
  }
  const r = await throttle(host, () => get(e.url));
  if (r.refused) return null;
  const final = r.url !== e.url ? r.url : null;
  let status, info = null;
  if (r.error) status = DEAD_ERR.test(r.error) ? 'dead' : 'blocked';
  else if (r.status === 404 || r.status === 410) status = 'dead';
  else if (r.status >= 400) status = 'blocked';
  else if (!r.body) status = 'unreadable';
  else {
    info = { ...readPage(r.body), via: 'page' };
    const fromPath = new URL(e.url).pathname.replace(/\/$/, ''), toPath = final ? new URL(final).pathname.replace(/\/$/, '') : fromPath;
    status = info.title && GONE.test(info.title) ? 'dead' : info.title && GENERIC.test(info.title) ? 'blocked' : final && fromPath && !toPath ? 'moved' : 'live';
    if (!info.title && !info.excerpt && !info.description) { status = 'unreadable'; info = null; }
    if (status !== 'live') info = null;   // a parked domain's or home page's title isn't the link's
  }
  return { status, final, ...(info || {}) };
}

(async () => {
  const t0 = Date.now();
  const store = loadStore(DATA);
  const found = await collect();
  for (const [url, f] of found) {   // keep first-seen dates, counts and labels current for saved links
    const e = store.get(url);
    if (e) Object.assign(e, { first: f.first, count: f.count, from: [...f.from] });
  }
  // new links; links whose saved title is a bot wall or app shell (read before those were recognized); and with
  // --retry, links blocked more than 30 days ago
  const due = (e) => !e || (e.via === 'page' && e.title && GENERIC.test(e.title))
    || (retry && e.status === 'blocked' && e.fetched < new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10));
  let todo = [...found.values()].filter((f) => due(store.get(f.url)));
  const pending = [...store.values()].filter((e) => e.archive === 'pending' && !due(e));
  console.log(`${found.size} links in the archive; ${store.size} saved; ${todo.length} to visit; ${pending.length} waiting for the Wayback Machine`);
  if (dry) {
    const hosts = new Map();
    for (const f of todo) { const h = new URL(f.url).hostname.replace(/^www\./, ''); hosts.set(h, (hosts.get(h) || 0) + 1); }
    console.log([...hosts].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([h, n]) => `${String(n).padStart(6)} ${h}`).join('\n'));
    return;
  }
  // interleave sites, so the workers aren't all waiting on one site's turn
  const byHost = new Map();
  for (const f of todo) { const h = new URL(f.url).hostname; (byHost.get(h) || byHost.set(h, []).get(h)).push(f); }
  todo = [];
  for (let i = 0, more = true; more; i++) { more = false; for (const list of byHost.values()) if (list[i]) { todo.push(list[i]); more = true; } }
  todo = todo.slice(0, limit);

  const counts = {}, archived = { found: 0, none: 0 };
  let done = 0, since = 0, visiting = true;
  const save = () => saveStore(DATA, store);
  const progress = () => process.stdout.write(`\rvisited ${done}/${todo.length} · ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ')} · archive: ${archived.found} found, ${archived.none} none, ${urgent.length + later.length} waiting${archivePause > Date.now() ? ` (paused ${Math.ceil((archivePause - Date.now()) / 60000)} min)` : ''}   `);
  const changed = () => { if (++since >= 100) { since = 0; save(); } };
  process.on('SIGINT', () => { save(); console.log('\nsaved; stopped (run it again to continue)'); process.exit(130); });

  // the Wayback Machine, one lookup at a time, alongside the visits: pages that are gone first, then pages that
  // only refused the visit. What's left when a run stops stays pending.
  const urgent = pending.filter((e) => e.status !== 'blocked'), later = pending.filter((e) => e.status === 'blocked');
  const enqueue = (e) => (e.status === 'blocked' ? later : urgent).push(e);
  const archiveWorker = (async () => {
    while (visiting || urgent.length || later.length) {
      const e = urgent.shift() || later.shift();
      if (!e) { await sleep(1000); continue; }
      const w = await wayback(e.url, e.first);
      if (!w) { enqueue(e); if (!visiting) break; continue; }   // the archive kept refusing; the next run retries
      if (w.none) { e.archive = 'none'; archived.none++; }
      else {
        Object.assign(e, { title: scrub(w.title) || null, site: scrub(w.site) || null, description: scrub(w.description) || null, published: w.published || null, excerpt: scrub(w.excerpt) || null, via: w.via });
        e.archive = 'found'; archived.found++;
      }
      changed();
    }
  })();

  let next = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    while (next < todo.length) {
      const f = todo[next++];
      let r;
      try { r = await visit(f); } catch (e) { r = { status: 'blocked' }; }
      done++;
      if (r) {
        const final = r.final && normalize(r.final) ? r.final : null;
        const e = {
          url: f.url, first: f.first, count: f.count, from: [...f.from], status: r.status, final,
          title: scrub(r.title) || null, site: scrub(r.site) || null, description: scrub(r.description) || null,
          published: r.published || null, excerpt: scrub(r.excerpt) || null, via: r.via || null, fetched: TODAY,
          archive: r.status === 'live' || r.status === 'unreadable' ? null : 'pending',
        };
        store.set(f.url, e);
        if (e.archive) enqueue(e);
        counts[r.status] = (counts[r.status] || 0) + 1;
      } else counts.refused = (counts.refused || 0) + 1;
      changed();
      if (done % 25 === 0 || done === todo.length) progress();
    }
  }));
  visiting = false;
  const tick = setInterval(progress, 30000);
  await archiveWorker;
  clearInterval(tick);
  save();
  progress();
  const left = [...store.values()].filter((e) => e.archive === 'pending').length;
  console.log(`\ndone in ${((Date.now() - t0) / 60000).toFixed(1)} min; ${store.size} links saved in links/${left ? `; ${left} still waiting for the Wayback Machine (run it again later)` : ''}`);
})().catch((e) => { console.error(e); process.exit(1); });
