// Soul Dox viewer — raw source adapters.
// A timeline event cites a raw file (sometimes a folder) and sits on a date. Every raw file is
// structured and every record inside it carries its own timestamp, so "show me the source" means
// "show the records in that file from that day". One adapter per source family answers that;
// generic JSON / CSV / HTML / text / folder adapters cover the long tail. Nothing is written.
//
// lookup({ src, date, label, id }) -> { file, exists, size, kind, title, note, records, total, truncated }
//   records: [{ time, who, text, meta: {k: v}, link, drill: {id}, more: {offset, length} }]
'use strict';
const fs = require('fs');
const path = require('path');
const { twitterNames } = require('../scripts/lib/twitter-names');
const { loadTwitterContext, idTime, stripMentions } = require('../scripts/lib/twitter-context');
const { findPlugins, context: pluginContext, readRecords, recordText } = require('../scripts/lib/plugins');
const { loadClaudeCode } = require('../scripts/lib/claude-code');
const { recordWords } = require('../scripts/lib/comments');

const MAX_RECORDS = 500;
const CACHE_MAX = 14;         // parsed big files kept in memory
const MAX_FILE_GENERIC = 80e6; // generic JSON/HTML parsing limit (bytes)
const pad2 = (n) => String(n).padStart(2, '0');

// ---- small utilities --------------------------------------------------------------------------

function localDate(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function utcDate(d) { return d.toISOString().slice(0, 10); }
function localTime(d) { return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A moment on the owner's clock where they were then (lib/local-time.js), which is how days are filed and what the
// day lines' times show: not this computer's zone, which may be three hours from where a message was sent.
const { localStamp } = require('../scripts/lib/local-time');
const own = (d) => localStamp(d.getTime());
// Time label for a record on the requested day; records matched through their UTC date show their own day too.
function tl(d, date) { const s = own(d); return s.day === date ? s.time : `${MON[+s.day.slice(5, 7) - 1]} ${+s.day.slice(8, 10)} ${s.time}`; }
// A record counts as "that day" if its day on the owner's clock matches, or its UTC date: lines written before
// days were filed by local time may still sit on their UTC day.
function onDate(d, date) { return d instanceof Date && !isNaN(d) && (own(d).day === date || utcDate(d) === date); }
function fromEpoch(n) { return new Date(n > 1e14 ? n / 1000 : n > 1e11 ? n : n * 1000); } // µs, ms or s

// Date in any of the shapes the exports use; null if not a date.
function anyDate(v) {
  if (v instanceof Date) return v;
  if (typeof v === 'number') return v > 1e8 && v < 1e17 ? fromEpoch(v) : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*(Z|UTC|[+-]\d{2}:?\d{2})?)?$/))) {
    if (!m[4]) return new Date(+m[1], +m[2] - 1, +m[3], 12); // date only: noon local avoids UTC-shift surprises
    const tz = m[7] ? (m[7] === 'UTC' ? 'Z' : m[7]) : '';
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${(m[6] || '00').slice(0, 2)}${tz}`);
    return isNaN(d) ? null : d;
  }
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/))) return new Date(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1] - 1, +m[2], 12);
  if (/^\d{10,16}$/.test(s)) return fromEpoch(+s);
  if (/^[A-Z][a-z]{2} [A-Z][a-z]{2} \d\d? \d\d:\d\d:\d\d [+-]\d{4} \d{4}$/.test(s) || /^\w{3}, \d{1,2} \w{3} \d{4}/.test(s)) { const d = new Date(s); return isNaN(d) ? null : d; }
  // "May 21, 2026, 12:09:08 AM EDT" (YouTube, local time, with a narrow no-break space before AM) and
  // "Thursday, September 12, 2019 at 10:33:21 AM UTC" (Google Chat). Month may be abbreviated.
  if ((m = s.match(/^(?:[A-Z][a-z]+day, )?([A-Z][a-z]{2})[a-z]* (\d{1,2}), (\d{4})(?:,? (?:at )?(\d{1,2}):(\d{2})(?::(\d{2}))?[\s ]*([AP]M))?(?:[\s ]+(UTC|GMT))?/))) {
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[1]);
    if (mon < 0) return null;
    let h = m[4] ? +m[4] % 12 : 12; if (m[7] === 'PM') h += 12;
    return m[8] ? new Date(Date.UTC(+m[3], mon, +m[2], h, +(m[5] || 0), +(m[6] || 0))) : new Date(+m[3], mon, +m[2], h, +(m[5] || 0), +(m[6] || 0));
  }
  return null;
}

// Facebook and Instagram exports hold UTF-8 bytes re-encoded as Latin-1; this puts emoji and accents back.
function fixMojibake(s) {
  if (typeof s !== 'string' || !/[\u00c2-\u00f4][\u0080-\u00bf]/.test(s)) return s;
  try { return Buffer.from(s, 'latin1').toString('utf8'); } catch { return s; }
}
function stripTags(html) {
  return html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/ /g, ' ');
}

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const header = (rows.shift() || []).map((h) => h.replace(/^\ufeff/, '').trim());
  return rows.filter((r) => r.length > 1 || r[0]).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

// Flatten an object to "a.b: value" pairs for the meta table (strings and numbers only, bounded).
function flatten(obj, prefix = '', out = {}, depth = 0, fix = (s) => s) {
  if (depth > 3 || Object.keys(out).length > 24) return out;
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    // Facebook's [{label, value}] lists read better as label: value pairs.
    if (k === 'label_values' && Array.isArray(v)) { for (const lv of v) if (lv && lv.label) out[fix(lv.label)] = fix(String(lv.value ?? lv.href ?? '')); continue; }
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') continue;
    if (typeof v === 'string') out[key] = fix(v.length > 400 ? v.slice(0, 400) + '…' : v);
    else if (typeof v === 'number') out[key] = v;
    else if (Array.isArray(v)) { if (v.every((x) => typeof x !== 'object')) out[key] = v.slice(0, 10).join(', '); else v.slice(0, 5).forEach((x, i) => flatten(x, `${key}[${i}]`, out, depth + 1, fix)); }
    else flatten(v, key, out, depth + 1, fix);
  }
  return out;
}
// Which field carries the record's "text", in order of preference.
const TEXT_PRIORITY = ['title', 'text', 'textcontent', 'content', 'message', 'body', 'comment', 'utterance', 'summary', 'query', 'full_text', 'description', 'product name', 'name', 'track', 'reaction', 'value', 'label'];
const TEXT_KEYS = new RegExp(`^(${TEXT_PRIORITY.join('|').replace(/ /g, '\\s')})$`, 'i');
function pickText(flat) {
  const keys = Object.keys(flat);
  for (const want of TEXT_PRIORITY) { const k = keys.find((x) => x.split('.').pop().toLowerCase() === want); if (k && String(flat[k]).trim()) return String(flat[k]); }
  const k = keys.find((x) => typeof flat[x] === 'string' && flat[x].length > 3);
  return k ? String(flat[k]) : '';
}

// ---- cache of parsed files -------------------------------------------------------------------------
// Keyed by path; evicts least-recently-used entries once the files behind them exceed CACHE_BYTES,
// so a 40 MB tweet archive and a 70 MB Spotify history don't pile up with everything else.
const CACHE_BYTES = 160e6;
const cache = new Map(); // abs -> { key, value, used, size }

// Twitter DM senders are numeric ids; name them from the archive's own tweets, rebuilt when tweets.js changes.
const twNames = new Map(); // data dir -> { key, names }
function twitterNamesFor(data) {
  let key = '';
  try { const st = fs.statSync(path.join(data, 'tweets.js')); key = `${st.size}:${st.mtimeMs}`; } catch {}
  const hit = twNames.get(data);
  if (hit && hit.key === key) return hit.names;
  const names = twitterNames(data);
  twNames.set(data, { key, names });
  return names;
}

// Tweets fetched by scripts/fetch-twitter-context.js. The file grows for days while the fetcher runs,
// so reload it at most every ten minutes.
let twContext = { at: 0, key: '', ctx: { byId: new Map(), missing: new Set() } };
function twitterContextFor(rawDir) {
  let key = '';
  try { const st = fs.statSync(path.join(rawDir, 'twitter-context', 'tweets.jsonl')); key = `${st.size}:${st.mtimeMs}`; } catch { return twContext.ctx; }
  if (key !== twContext.key && Date.now() - twContext.at > 10 * 60e3) twContext = { at: Date.now(), key, ctx: loadTwitterContext(rawDir) };
  return twContext.ctx;
}
function cached(abs, loader) {
  const st = fs.statSync(abs);
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = cache.get(abs);
  if (hit && hit.key === key) { hit.used = Date.now(); return hit.value; }
  const value = loader(abs, st);
  cache.set(abs, { key, value, used: Date.now(), size: st.size });
  let total = [...cache.values()].reduce((a, c) => a + c.size, 0);
  while ((cache.size > CACHE_MAX || total > CACHE_BYTES) && cache.size > 1) {
    const [oldKey, old] = [...cache.entries()].sort((a, b) => a[1].used - b[1].used)[0];
    if (oldKey === abs) break;
    cache.delete(oldKey); total -= old.size;
  }
  return value;
}
const readJson = (abs) => JSON.parse(fs.readFileSync(abs, 'utf8'));
// Twitter's archive files are JS: "window.YTD.x.part0 = [ ... ]"
const readYtd = (abs) => { const raw = fs.readFileSync(abs, 'utf8'); return JSON.parse(raw.slice(raw.indexOf('['))); };

// ---- citation -> file ----------------------------------------------------------------------------------

// "Sam's calendar.ics" was written over an email-named file when identifiers were masked.
// Find the real file through the person's known handles (meta/aliases.json); if only one
// address-named calendar is left unclaimed, that one is the owner's.
function resolveMaskedCalendar(dir, base, aliases) {
  const m = base.match(/^(.+?)'s calendar\.ics$/i);
  if (!m) return null;
  let files;
  try { files = fs.readdirSync(dir).filter((n) => /@.*\.ics$/i.test(n)); } catch { return null; }
  const first = m[1].toLowerCase();
  const claimed = new Set();
  let mine = null;
  for (const p of Object.values(aliases || {})) {
    const names = [p.canonical || '', ...(p.aliases || []).map((a) => a.name || '')].map((s) => s.toLowerCase());
    const hit = files.find((f) => names.some((n) => n && f.toLowerCase().startsWith(n.split('@')[0] + '@')));
    if (!hit) continue;
    claimed.add(hit);
    if ((p.canonical || '').toLowerCase().split(/\s|\s*\(/)[0] === first) mine = hit;
  }
  if (mine) return mine;
  const rest = files.filter((f) => !claimed.has(f));
  return rest.length === 1 ? rest[0] : null;
}

function resolveCitation(rawDir, src, aliases) {
  let s = String(src || '').trim();
  let id = null, handle = null, m;
  if ((m = s.match(/\s*`([^`]+)`\s*$/))) { id = m[1]; s = s.slice(0, m.index); }
  if ((m = s.match(/\s*\(([^()]+)\)\s*$/)) && !/\.\w+\)$/.test(s)) { handle = m[1]; s = s.slice(0, m.index); }
  s = s.trim();
  let rel = s.replace(/^_raw\//, '');
  if (/^Claude\//.test(rel)) rel = 'llm-chats/Claude/extracted/' + rel.slice(7);
  rel = rel.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!rel || rel.split('/').includes('..')) return null;
  let abs = path.resolve(rawDir, rel);
  if (!abs.startsWith(path.resolve(rawDir) + path.sep)) return null;
  let st = null;
  try { st = fs.statSync(abs); } catch {}
  // Citations with masked digits ("+1269•••••55 - Placed - ….html") or a different apostrophe: find the real name.
  if (!st) {
    const dir = path.dirname(abs), base = path.basename(abs);
    try {
      const re = new RegExp('^' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/•/g, '\\d').replace(/['’]/g, "['’]") + '$');
      const hit = fs.readdirSync(dir).find((n) => re.test(n)) || resolveMaskedCalendar(dir, base, aliases);
      if (hit) { abs = path.join(dir, hit); rel = path.posix.join(path.posix.dirname(rel), hit); st = fs.statSync(abs); }
    } catch {}
  }
  return { src, rel, abs, id, handle, exists: Boolean(st), isDir: Boolean(st && st.isDirectory()), size: st ? st.size : 0 };
}

// ---- adapters ---------------------------------------------------------------------------------------------
// Each: { name, test(info, ctx) -> bool, run(info, ctx) -> { title?, note?, records, kind? } }

const adapters = [];

// Source plugins (sources/*.js; docs/plugins.md): the records a plugin read from the cited file, on that day.
// A label naming one of its threads ("Telegram: Sam") or one of its lines ("Steam installs") narrows it to those.
// Plugins come first, so a data repo's plugin can take over a file from a built-in adapter below.
const pluginRecords = new Map(); // id -> { sig, records, files }
function filesSig(RAW, files) {
  return files.map((f) => { try { const st = fs.statSync(path.join(RAW, f.replace(/^_raw\//, ''))); return `${st.size}:${st.mtimeMs}`; } catch { return '-'; } }).join('|');
}
// rel: the cited file under _raw/; plugins that name their folder are read only for files inside it
// One click on "raw" asks twice (which adapter, then its records), and each ask used to load the plugins, re-read
// meta/aliases.json and stat every file a plugin cites. For a few seconds the last answer stands.
const FRESH_MS = 5000;
let loaded = { at: 0, plugins: null, ctx: null };
function loadedPlugins(rel) {
  const out = [];
  if (Date.now() - loaded.at > FRESH_MS) {
    try { loaded = { at: Date.now(), plugins: findPlugins(), ctx: pluginContext() }; } catch { return out; }
  }
  const { plugins, ctx } = loaded;
  for (const p of plugins.values()) {
    if (p.viewer === false) continue;   // the viewer has a better reader of its own (Gmail's mbox)
    // folder: a path under _raw/, a list of them, or a function of ctx giving them (folders set in the config)
    const folders = [].concat(typeof p.folder === 'function' ? p.folder(ctx) : p.folder || []).filter(Boolean);
    if (folders.length && rel && !folders.some((f) => rel.startsWith(`${f.replace(/\/$/, '')}/`))) continue;
    if (p.detect && !p.detect(ctx)) continue;
    let hit = pluginRecords.get(p.id);
    if (hit && Date.now() - hit.checked > FRESH_MS) {
      if (hit.sig === filesSig(ctx.RAW, hit.files)) hit.checked = Date.now(); else hit = null;   // a cited file changed: read again
    }
    if (!hit) {
      try {
        const records = readRecords(p, ctx);
        const files = [...new Set(records.flatMap((r) => [r.ref.file, ...(r.ref.also || [])]))];
        hit = { records, files, sig: filesSig(ctx.RAW, files), checked: Date.now() };
        pluginRecords.set(p.id, hit);
      } catch { continue; }
    }
    out.push({ p, ctx, ...hit });
  }
  return out;
}
adapters.push({
  name: 'plugin',
  test: (i) => !i.isDir && loadedPlugins(i.rel).some((x) => x.files.includes(`_raw/${i.rel}`)),
  run(i, { date, label }) {
    const file = `_raw/${i.rel}`;
    const { p, ctx, records } = loadedPlugins(i.rel).find((x) => x.files.includes(file));
    // records from this file, or that say they belong with it (ref.also), less those another record has more fully
    const day = records.filter((r) => (r.ref.file === file || (r.ref.also || []).includes(file)) && !r.shadowed && onDate(Number.isFinite(r.time) ? new Date(r.time) : anyDate(r.day), date));
    // what a record would say as a timeline line, for records with no text of their own (activity)
    const line = (r) => { try { return (p.lines ? p.lines([r], ctx) : [])[0] || null; } catch { return null; } };
    const shown = day.map((r) => ({ r, l: line(r) }));
    const want = (label || '').trim();
    const narrowed = want ? shown.filter(({ r, l }) => r.thread === want || (l && l.label === want)) : [];
    const list = (narrowed.length ? narrowed : shown).sort((a, b) => (a.r.time || 0) - (b.r.time || 0));
    const threads = new Set(list.map(({ r }) => r.thread).filter(Boolean));
    const out = list.map(({ r, l }) => {
      const meta = {};
      for (const a of r.attachments || []) meta[a.type || 'attachment'] = path.basename(a.path || a.url || '');
      if (r.ref.locator) meta.at = r.ref.locator;
      const text = r.text != null || (r.attachments || []).length ? recordText(r) : l ?`${l.label}${l.text ? `: ${l.text}` : ''}` : r.kind;
      // ref: what a comment on this record keeps to find it again (scripts/lib/comments.js): its words are its
      // own text, not the markers shown before it for attachments (a caption added later changes those)
      const words = recordWords(r, text).slice(0, 400);
      return {
        time: Number.isFinite(r.time) ? tl(new Date(r.time), date) : undefined,
        who: r.author || undefined,
        text,
        section: threads.size > 1 ? r.thread : undefined,
        link: (r.links || [])[0],
        meta,
        ref: { plugin: p.id, id: String(r.id), time: Number.isFinite(r.time) ? r.time : r.day, ...(text.startsWith(words) ? {} : { text: words }) },
      };
    });
    const title = threads.size === 1 ? [...threads][0] : narrowed.length ? want : p.name || p.id;
    return { title, note: `${out.length} ${out.length === 1 ? 'record' : 'records'} that day`, records: out };
  },
});

// Twitter archive folder: tweets.js (+ direct-messages.js); the citation names the account in parentheses.
adapters.push({
  name: 'twitter',
  test: (i) => i.isDir && /^twitter\/twitter-/.test(i.rel),
  run(i, { date, label }) {
    const data = path.join(i.abs, 'data');
    const acct = (() => { try { return cached(path.join(data, 'account.js'), readYtd)[0]?.account || {}; } catch { return {}; } })();
    const handle = i.handle || acct.username || '';
    const wantDm = /\bDM\b/i.test(label || '');
    // what he replied to, quoted and liked (scripts/fetch-twitter-context.js), refreshed as the fetcher adds to it
    const ctx = twitterContextFor(path.join(i.abs, '../..'));
    // Both archives are cached in slimmed form: the full tweet objects are ~10x the file size in memory.
    const tweets = [];
    try {
      const slim = cached(path.join(data, 'tweets.js'), (abs) => readYtd(abs).map(({ tweet: t }) => ({ at: Date.parse(t.created_at), id: t.id_str || t.id, text: t.full_text, likes: +t.favorite_count || 0, rts: +t.retweet_count || 0, reply: t.in_reply_to_screen_name || undefined, replyId: t.in_reply_to_user_id_str !== acct.accountId ? t.in_reply_to_status_id_str || undefined : undefined, quotes: (t.entities?.urls || []).map((u) => ((u.expanded_url || '').match(/(?:twitter|x)\.com\/\w+\/status\/(\d+)/) || [])[1]).filter(Boolean), src: stripTags(t.source || '') })));
      const shown = (id) => { const c = id && ctx.byId.get(id); return c ? `@${c.user}: ${stripMentions(c.text)}` : id && ctx.missing.has(id) ? '[deleted or protected]' : undefined; };
      for (const t of slim) {
        const d = new Date(t.at);
        if (!onDate(d, date)) continue;
        tweets.push({ d, time: tl(d, date), who: `@${handle}`, text: t.text, link: `https://x.com/${handle}/status/${t.id}`, meta: { likes: t.likes, retweets: t.rts, replyTo: t.reply, replyingTo: shown(t.replyId), quoting: t.quotes.map(shown).filter(Boolean).join(' / ') || undefined, source: t.src } });
      }
    } catch {}
    // replies and mentions he liked, on the day they were posted (the export has their text; the fetcher adds who wrote them)
    const liked = [];
    try {
      const me = new RegExp(`@${handle}\\b`, 'i');
      const mentions = cached(path.join(data, 'like.js'), (abs) => readYtd(abs).map(({ like: l }) => l).filter((l) => l.tweetId && me.test(l.fullText || '')).map((l) => ({ id: l.tweetId, text: l.fullText })));
      for (const l of mentions) {
        const c = ctx.byId.get(l.id);
        const d = new Date(c?.at || idTime(l.id));
        if (!onDate(d, date)) continue;
        liked.push({ d, time: tl(d, date), who: c ? `@${c.user}` : 'someone', text: c?.text || l.text, link: `https://x.com/i/web/status/${l.id}`, meta: { status: ctx.missing.has(l.id) ? 'deleted or protected' : c ? undefined : 'author not fetched yet' } });
      }
    } catch {}
    const dms = [];
    try {
      const names = twitterNamesFor(data);
      const slim = cached(path.join(data, 'direct-messages.js'), (abs) => readYtd(abs).flatMap(({ dmConversation: c }) => (c.messages || []).map(({ messageCreate: mc }) => mc && ({ at: Date.parse(mc.createdAt), conv: c.conversationId, from: mc.senderId, text: mc.text, media: (mc.mediaUrls || []).join(' ') || undefined })).filter(Boolean)));
      for (const mc of slim) {
        const d = new Date(mc.at);
        if (!onDate(d, date)) continue;
        dms.push({ d, time: tl(d, date), who: mc.from === acct.accountId ? `@${handle}` : names.nameOf(mc.from) || 'unknown account', text: mc.text, meta: { with: names.labelOf(mc.conv), media: mc.media } });
      }
    } catch {}
    const sort = (a) => a.sort((x, y) => x.d - y.d).map(({ d, ...r }) => r);
    const first = wantDm ? sort(dms) : sort(tweets), second = wantDm ? sort(tweets) : sort(dms);
    const records = [...first, ...second.map((r) => ({ ...r, section: wantDm ? 'tweets' : 'direct messages' })), ...sort(liked).map((r) => ({ ...r, section: 'liked replies' }))];
    return { title: `@${handle} on ${date}`, note: `${tweets.length} tweets, ${dms.length} direct messages, ${liked.length} liked replies that day`, records };
  },
});

// Claude Code prompts saved by parse-claude-code.js; the citation names the project ("prompts.jsonl (dungeon)").
adapters.push({
  name: 'claude-code',
  test: (i) => /^claude-code\/prompts\.jsonl$/.test(i.rel),
  run(i, { date }) {
    const { prompts, sessions } = loadClaudeCode(path.join(i.abs, '../..'));
    const day = prompts.filter((p) => (!i.handle || p.project === i.handle) && onDate(new Date(p.ts), date));
    // Group by session (in order of each session's first prompt that day), then by time.
    const order = new Map();
    for (const p of day) if (!order.has(p.session)) order.set(p.session, order.size);
    const records = day.sort((a, b) => order.get(a.session) - order.get(b.session) || a.ts.localeCompare(b.ts))
      .map((p) => ({ time: tl(new Date(p.ts), date), who: 'me', text: p.text.slice(0, 6000), section: sessions[p.session]?.title || 'Untitled session', meta: i.handle ? undefined : { project: p.project } }));
    return { title: `Claude Code${i.handle ? ` (${i.handle})` : ''}`, note: `${records.length} prompts in ${order.size} ${order.size === 1 ? 'session' : 'sessions'} that day`, records };
  },
});

// Game sessions Discord detected (scripts/parse-discord-games.js): those that ran on this day.
adapters.push({
  name: 'discord-games',
  test: (i) => /^discord\/game-sessions\.json$/.test(i.rel),
  run(i, { date }) {
    const records = [];
    for (const s of cached(i.abs, readJson)) {
      const start = new Date(s.start), end = new Date(s.end);
      if (!onDate(start, date) && !onDate(end, date)) continue;
      const h = Math.floor(s.minutes / 60), m = s.minutes % 60;
      records.push({ d: start, time: tl(start, date), who: s.game, text: `running until ${tl(end, date)}, ${h ? `${h}h ` : ''}${m}m in all`, meta: { store: s.store || undefined } });
    }
    records.sort((a, b) => a.d - b.d).forEach((r) => delete r.d);
    return { title: 'Games Discord saw running', note: 'detected by Discord whether or not activity sharing was on; a game left open counts too', records };
  },
});

// Messenger's encrypted chats from secure storage: _raw/facebook-e2ee/extracted/<Name>_<n>.json.
// Discord export: Messages/c<id>/messages.json (only your own messages) with channel.json beside it.
adapters.push({
  name: 'discord',
  test: (i) => /^discord\/.*\/messages\.json$/.test(i.rel),
  run(i, { date }) {
    let ch = {};
    try { ch = cached(path.join(path.dirname(i.abs), 'channel.json'), readJson); } catch {}
    const records = [];
    for (const m of cached(i.abs, readJson)) {
      const d = anyDate(m.Timestamp + ' UTC');
      if (!onDate(d, date)) continue;
      records.push({ d, time: tl(d, date), who: 'me', text: m.Contents || (m.Attachments ? '[attachment]' : ''), meta: { attachments: m.Attachments || undefined } });
    }
    records.sort((a, b) => a.d - b.d).forEach((r) => delete r.d);
    const title = ch.guild ? `#${ch.name} in ${ch.guild.name}` : ch.name || (ch.recipients ? `DM ${ch.recipients.join(', ')}` : i.rel);
    return { title, note: 'Discord exports only include your own messages', records };
  },
});

// Google Calendar .ics: VEVENTs starting that day, plus recurring ones that land on it.
function parseIcs(abs) {
  const text = fs.readFileSync(abs, 'utf8').replace(/\r?\n[ \t]/g, '');
  const events = []; let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const [key, ...params] = line.slice(0, i).split(';'); const val = line.slice(i + 1);
    if (key === 'DTSTART' || key === 'DTEND') cur[key] = { val, dateOnly: params.includes('VALUE=DATE'), tz: (params.find((p) => p.startsWith('TZID=')) || '').slice(5) };
    else cur[key] = val.replace(/\\,/g, ',').replace(/\\n/g, '\n').replace(/\\;/g, ';');
  }
  return events;
}
function icsDate(dt) {
  if (!dt) return null;
  const m = dt.val.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/);
  if (!m) return null;
  if (!m[4]) return new Date(+m[1], +m[2] - 1, +m[3], 12);
  return m[7] ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}
function rruleHits(ev, start, date) {
  const r = Object.fromEntries((ev.RRULE || '').split(';').map((p) => p.split('=')));
  if (!r.FREQ) return false;
  const target = new Date(date + 'T12:00:00');
  if (target < new Date(localDate(start) + 'T00:00:00')) return false;
  if (r.UNTIL && target > icsDate({ val: r.UNTIL })) return false;
  const interval = +(r.INTERVAL || 1);
  const days = Math.round((target - new Date(localDate(start) + 'T12:00:00')) / 864e5);
  const DOW = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  switch (r.FREQ) {
    case 'DAILY': return days % interval === 0;
    case 'WEEKLY': { const by = r.BYDAY ? r.BYDAY.split(',') : [DOW[start.getDay()]]; return by.includes(DOW[target.getDay()]) && Math.floor(days / 7) % interval === 0; }
    case 'MONTHLY': { const dom = r.BYMONTHDAY ? +r.BYMONTHDAY : start.getDate(); const months = (target.getFullYear() - start.getFullYear()) * 12 + target.getMonth() - start.getMonth(); return target.getDate() === dom && months % interval === 0; }
    case 'YEARLY': return target.getMonth() === start.getMonth() && target.getDate() === start.getDate();
    default: return false;
  }
}
adapters.push({
  name: 'ics',
  test: (i) => /\.ics$/i.test(i.rel),
  run(i, { date }) {
    const records = [];
    for (const ev of cached(i.abs, parseIcs)) {
      const start = icsDate(ev.DTSTART); if (!start) continue;
      const direct = onDate(start, date);
      const recurring = !direct && ev.RRULE && rruleHits(ev, start, date);
      if (!direct && !recurring) continue;
      const end = icsDate(ev.DTEND);
      records.push({ time: ev.DTSTART.dateOnly ? 'all day' : localTime(start) + (end && !ev.DTEND.dateOnly ? `–${localTime(end)}` : ''), who: path.basename(i.rel, '.ics'), text: ev.SUMMARY || '(no title)',
        meta: { description: ev.DESCRIPTION || undefined, location: ev.LOCATION || undefined, recurring: recurring ? ev.RRULE : undefined, status: ev.STATUS || undefined } });
    }
    return { title: path.basename(i.rel), records };
  },
});

// YouTube Takeout history pages (watch-history.html / search-history.html).
adapters.push({
  name: 'youtube-html',
  test: (i) => /YouTube.*\/(watch|search)-history\.html$/.test(i.rel),
  run(i, { date }) {
    const items = cached(i.abs, (abs) => {
      const html = fs.readFileSync(abs, 'utf8'); const out = [];
      const re = /class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">([\s\S]*?)<\/div>/g;
      let m;
      while ((m = re.exec(html))) {
        const inner = m[1];
        const links = [...inner.matchAll(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g)];
        const plain = stripTags(inner).split('\n').map((s) => s.trim()).filter(Boolean);
        const when = plain[plain.length - 1] || '';
        const action = (plain[0] || '').split(' ')[0];
        out.push({ action, title: links[0] ? stripTags(links[0][2]) : plain[0] || '', url: links[0]?.[1], channel: links[1] ? stripTags(links[1][2]) : undefined, when, d: anyDate(when) });
      }
      return out;
    });
    const records = items.filter((x) => onDate(x.d, date)).sort((a, b) => a.d - b.d)
      .map((x) => ({ time: localTime(x.d), who: x.channel, text: `${x.action} ${x.title}`.trim(), link: x.url, meta: { when: x.when } }));
    return { title: path.basename(i.rel), records };
  },
});

// Spotify extended streaming history folder: every play that day.
adapters.push({
  name: 'spotify',
  test: (i) => i.isDir && /^Spotify\//.test(i.rel),
  run(i, { date }) {
    const files = fs.readdirSync(i.abs).filter((f) => /^Streaming_History.*\.json$/.test(f));
    const year = date.slice(0, 4);
    const records = [];
    for (const f of files) {
      if (!f.includes(year) && !f.includes(String(+year - 1)) && !f.includes(String(+year + 1))) continue; // file names carry the year
      const slim = cached(path.join(i.abs, f), (abs) => readJson(abs).map((e) => ({ at: Date.parse(e.ts), ms: e.ms_played || 0, artist: e.master_metadata_album_artist_name || e.episode_show_name || '', track: e.master_metadata_track_name || e.episode_name || e.audiobook_title || '(unknown)', album: e.master_metadata_album_album_name || undefined, platform: e.platform, skipped: e.skipped ? 'yes' : undefined, uri: e.spotify_track_uri || e.spotify_episode_uri || undefined })));
      for (const e of slim) {
        const d = new Date(e.at); if (!onDate(d, date)) continue;
        records.push({ d, time: tl(d, date), who: e.artist, text: e.track, meta: { album: e.album, played: `${Math.round(e.ms / 6000) / 10} min`, platform: e.platform, skipped: e.skipped, uri: e.uri } });
      }
    }
    records.sort((a, b) => a.d - b.d).forEach((r) => delete r.d);
    return { title: 'Spotify plays', note: `${records.length} plays`, records };
  },
});

// Google Fit: the day's activity CSV is itself one day; the sessions folder is listed by file-name date.
adapters.push({
  name: 'fit-sessions',
  test: (i) => i.isDir && /Fit\/All Sessions$/.test(i.rel),
  run(i, { date }) {
    const prev = localDate(new Date(new Date(date + 'T12:00:00').getTime() - 864e5));
    const files = fs.readdirSync(i.abs).filter((f) => f.endsWith('.json') && (f.startsWith(date) || f.startsWith(prev))).sort();
    const records = [];
    for (const f of files) {
      let j; try { j = readJson(path.join(i.abs, f)); } catch { continue; }
      const start = anyDate(j.startTime), end = anyDate(j.endTime);
      if (!onDate(start, date) && !onDate(end, date)) continue;
      const mins = j.duration ? Math.round(parseFloat(j.duration) / 60) : null;
      const agg = Object.fromEntries((j.aggregate || []).map((a) => [a.metricName.replace('com.google.', ''), a.floatValue ?? a.intValue]));
      records.push({ time: start ? localTime(start) + (end ? `–${localTime(end)}` : '') : '', who: j.fitnessActivity || f.split('_').pop().replace('.json', ''), text: `${j.fitnessActivity || 'session'}${mins ? ` · ${mins} min` : ''}`, meta: { file: f, ...agg } });
    }
    return { title: 'Google Fit sessions', records };
  },
});

// Gmail mbox: index once (byte offsets by day), then list the day's messages; bodies are fetched on demand.
adapters.push({
  name: 'mbox',
  test: (i) => /\.mbox$/i.test(i.rel),
  run(i, { date }, ctx) {
    const idx = ctx.mbox.get(i.abs);
    if (idx.status !== 'ready') return { title: path.basename(i.rel), kind: 'mbox', building: true, progress: idx.progress, note: 'Indexing the mailbox (one time, a few minutes for a multi-gigabyte file)…', records: [] };
    const list = idx.byDate.get(date) || [];
    const records = list.map((m) => ({ time: m.t, who: m.f, text: m.s, meta: { to: m.to, labels: m.lb }, more: { offset: m.o, length: m.l } }));
    return { title: path.basename(i.rel), kind: 'mbox', note: `${records.length} messages that day · click one to read it`, records };
  },
});

// ChatGPT export: conversations-NNN.json; with an id in the citation show that conversation, else list the day's.
function chatMessages(convo) {
  const msgs = Object.values(convo.mapping || {}).map((n) => n.message).filter((m) => m && m.author && m.content);
  msgs.sort((a, b) => (a.create_time || 0) - (b.create_time || 0));
  const out = [];
  for (const m of msgs) {
    const role = m.author.role; if (role === 'system' || role === 'tool') continue;
    const parts = (m.content.parts || []).map((p) => (typeof p === 'string' ? p : p?.text || (p?.content_type ? `[${p.content_type}]` : ''))).filter(Boolean);
    const text = parts.join('\n').trim(); if (!text) continue;
    const d = m.create_time ? fromEpoch(m.create_time) : null;
    out.push({ time: d ? localTime(d) : '', who: role === 'user' ? 'me' : role, text: text.length > 6000 ? text.slice(0, 6000) + '…' : text });
  }
  return out;
}
adapters.push({
  name: 'openai',
  test: (i) => /^llm-chats\/OpenAI\/.*conversations-\d+\.json$/.test(i.rel),
  run(i, { date, id }) {
    const convos = cached(i.abs, readJson);
    if (id) {
      const c = convos.find((x) => x.id === id || x.conversation_id === id);
      if (!c) return { title: 'ChatGPT', note: 'That conversation is not in this file.', records: [] };
      return { title: c.title || 'Untitled', note: `ChatGPT · ${c.default_model_slug || ''} · started ${localDate(fromEpoch(c.create_time))}`, records: chatMessages(c) };
    }
    const records = convos.filter((c) => onDate(fromEpoch(c.create_time || 0), date)).map((c) => ({
      time: localTime(fromEpoch(c.create_time)), who: c.default_model_slug || 'ChatGPT', text: c.title || 'Untitled', meta: { messages: Object.keys(c.mapping || {}).length }, drill: { id: c.id } }));
    return { title: 'ChatGPT conversations', note: 'click a conversation to read it', records };
  },
});

// Claude export: conversations.json with chat_messages; the citation carries the uuid.
adapters.push({
  name: 'claude',
  test: (i) => /^llm-chats\/Claude\/.*conversations\.json$/.test(i.rel),
  run(i, { date, id }) {
    const convos = cached(i.abs, readJson);
    const render = (c) => (c.chat_messages || []).map((m) => { const d = anyDate(m.created_at); return { time: d ? localTime(d) : '', who: m.sender === 'human' ? 'me' : m.sender, text: (m.text || (m.content || []).map((p) => p.text || '').join('\n')).slice(0, 6000) }; });
    if (id) {
      const c = convos.find((x) => x.uuid === id);
      if (!c) return { title: 'Claude', note: 'That conversation is not in this file.', records: [] };
      return { title: c.name || 'Untitled', note: `Claude · started ${localDate(anyDate(c.created_at))}`, records: render(c) };
    }
    const records = convos.filter((c) => onDate(anyDate(c.created_at), date)).map((c) => ({ time: localTime(anyDate(c.created_at)), who: 'Claude', text: c.name || 'Untitled', meta: { messages: (c.chat_messages || []).length }, drill: { id: c.uuid } }));
    return { title: 'Claude conversations', note: 'click a conversation to read it', records };
  },
});

// Grok export: conversations[].conversation + responses[].response with create_time.
adapters.push({
  name: 'grok',
  test: (i) => /^Grok\/.*\.json$/.test(i.rel),
  run(i, { date, id }) {
    const j = cached(i.abs, readJson);
    const list = j.conversations || [];
    const render = (c) => (c.responses || []).map(({ response: r }) => { const d = anyDate(r?.create_time); return { time: d ? localTime(d) : '', who: r?.sender === 'human' ? 'me' : r?.sender || '', text: (r?.message || '').slice(0, 6000) }; });
    if (id) { const c = list.find((x) => x.conversation?.id === id); return c ? { title: c.conversation.title || 'Untitled', records: render(c) } : { title: 'Grok', note: 'Conversation not found.', records: [] }; }
    const records = list.filter((c) => onDate(anyDate(c.conversation?.create_time), date)).map((c) => ({ time: localTime(anyDate(c.conversation.create_time)), who: 'Grok', text: c.conversation.title || 'Untitled', drill: { id: c.conversation.id } }));
    return { title: 'Grok conversations', note: 'click a conversation to read it', records };
  },
});

// Bluesky repo.car (needs @ipld/car and cbor-x from the project's node_modules, like parse-bluesky.js).
adapters.push({
  name: 'bluesky',
  test: (i) => /\.car$/.test(i.rel),
  run(i, { date }) {
    let CarReader, decode;
    try { ({ CarReader } = require('@ipld/car')); ({ decode } = require('cbor-x')); } catch { return { title: 'repo.car', note: 'Needs the @ipld/car and cbor-x packages (npm install in the repo root).', records: [] }; }
    const recs = cached(i.abs, (abs) => {
      // CarReader is async; block with a deasync-free trick: parse synchronously via the buffer API is not available,
      // so cache a promise and let the first call report "building".
      const p = (async () => { const out = []; const reader = await CarReader.fromBytes(fs.readFileSync(abs)); for await (const { bytes } of reader.blocks()) { try { const r = decode(bytes); if (r && typeof r === 'object' && r.$type && r.createdAt) out.push(r); } catch {} } return out; })();
      return { p, value: null, then: p.then((v) => { recs.value = v; }) };
    });
    if (!recs.value) return { title: 'Bluesky', building: true, note: 'Decoding the repository…', records: [] };
    const records = recs.value.filter((r) => onDate(anyDate(r.createdAt), date)).map((r) => {
      const d = anyDate(r.createdAt); const type = r.$type.replace('app.bsky.', '');
      const text = r.text || (r.subject?.uri ? `${type}: ${r.subject.uri}` : r.subject ? `${type}: ${r.subject}` : type);
      return { d, time: tl(d, date), who: type, text, meta: flatten(r) };
    }).sort((a, b) => a.d - b.d);
    records.forEach((r) => delete r.d);
    return { title: 'Bluesky records', records };
  },
});

// Generic CSV: rows where any cell is that date.
adapters.push({
  name: 'csv',
  test: (i) => /\.csv$/i.test(i.rel) && i.size < MAX_FILE_GENERIC,
  run(i, { date }) {
    const rows = cached(i.abs, (abs) => parseCsv(fs.readFileSync(abs, 'utf8')));
    const whole = /Daily activity metrics\/\d{4}-\d{2}-\d{2}\.csv$/.test(i.rel); // the file is the day
    const records = [];
    for (const row of rows) {
      let when = null;
      if (!whole) {
        for (const v of Object.values(row)) { const d = anyDate(v); if (d && onDate(d, date)) { when = d; break; } }
        if (!when) continue;
      }
      const clean = Object.fromEntries(Object.entries(row).filter(([, v]) => v && !/^(Not Available|Not Applicable|"Not available")$/i.test(v)).map(([k, v]) => [k, v.replace(/^"+|"+$/g, '')]));
      if (whole) { // Google Fit 15-minute buckets: keep the ones with movement, as one readable line
        const steps = clean['Step count'], dist = clean['Distance (m)'], kcal = clean['Calories (kcal)'];
        if (!steps && !dist) continue;
        records.push({ time: (row['Start time'] || '').slice(0, 5) + '–' + (row['End time'] || '').slice(0, 5), who: '', text: [steps && `${steps} steps`, dist && `${Math.round(+dist)} m`, kcal && `${Math.round(+kcal)} kcal`, clean['Move Minutes count'] && `${clean['Move Minutes count']} move min`].filter(Boolean).join(' · '), meta: {} });
        continue;
      }
      const textKey = Object.keys(clean).find((k) => TEXT_KEYS.test(k)) || Object.keys(clean).find((k) => /title|name|utterance|body|subject|product|query|search/i.test(k));
      const text = textKey ? clean[textKey] : Object.values(clean).slice(0, 3).join(' · ');
      records.push({ d: when, time: when && /\d:\d/.test(when.toISOString()) && when.getHours() + when.getMinutes() ? localTime(when) : '', who: '', text, meta: Object.fromEntries(Object.entries(clean).filter(([k]) => k !== textKey).slice(0, 16)) });
      if (records.length >= MAX_RECORDS) break;
    }
    if (!whole) records.sort((a, b) => (a.d || 0) - (b.d || 0));
    records.forEach((r) => delete r.d);
    return { title: path.basename(i.rel), note: `${rows.length.toLocaleString()} rows in the file`, records };
  },
});

// Generic JSON: any object carrying a date-like field that lands on the day.
const DATE_KEY = /time|date|stamp|created|modified|recorded|changed|_at$/i;
adapters.push({
  name: 'json',
  test: (i) => /\.json$/i.test(i.rel) && i.size < MAX_FILE_GENERIC,
  run(i, { date }) {
    const j = cached(i.abs, readJson);
    const fix = /^(facebook|Instagram)\//.test(i.rel) ? fixMojibake : (s) => s;
    const records = [];
    const visit = (node, depth, trail) => {
      if (records.length >= MAX_RECORDS || node === null || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) { for (const x of node) visit(x, depth + 1, trail); return; }
      let when = null;
      for (const [k, v] of Object.entries(node)) {
        if (!DATE_KEY.test(k) || (typeof v !== 'number' && typeof v !== 'string')) continue;
        const d = anyDate(v); if (d && onDate(d, date)) { when = d; break; }
      }
      if (when) {
        const flat = flatten(node, '', {}, 0, fix);
        const text = pickText(flat);
        const hasTime = when.getHours() + when.getMinutes() > 0;
        records.push({ d: when, time: hasTime ? localTime(when) : '', who: trail, text, meta: flat });
        return;
      }
      for (const [k, v] of Object.entries(node)) if (v && typeof v === 'object') visit(v, depth + 1, Array.isArray(v) ? trail || k : trail);
    };
    visit(j, 0, '');
    records.sort((a, b) => a.d - b.d).forEach((r) => delete r.d);
    return { title: path.basename(i.rel), records };
  },
});

// Generic HTML: text lines mentioning the day.
adapters.push({
  name: 'html',
  test: (i) => /\.html?$/i.test(i.rel) && i.size < MAX_FILE_GENERIC,
  run(i, { date }) {
    const lines = cached(i.abs, (abs) => stripTags(fs.readFileSync(abs, 'utf8')).split('\n').map((s) => s.trim()).filter(Boolean));
    const dt = new Date(date + 'T12:00:00');
    const forms = [date, `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][dt.getMonth()]} ${dt.getDate()}, ${dt.getFullYear()}`, `${dt.getMonth() + 1}/${dt.getDate()}/${dt.getFullYear()}`];
    const records = [];
    for (let k = 0; k < lines.length && records.length < MAX_RECORDS; k++) if (forms.some((f) => lines[k].includes(f))) records.push({ text: lines.slice(Math.max(0, k - 2), k + 1).join(' · ') });
    return { title: path.basename(i.rel), records };
  },
});

// Markdown / text: the whole file if small (Roam day pages, Keep notes), else the lines around the date.
adapters.push({
  name: 'text',
  test: (i) => /\.(md|txt|markdown)$/i.test(i.rel),
  run(i, { date }) {
    const text = fs.readFileSync(i.abs, 'utf8');
    if (text.length < 60000) return { title: path.basename(i.rel), records: [{ text }], whole: true };
    const lines = text.split('\n'); const records = [];
    lines.forEach((l, k) => { if (l.includes(date) && records.length < MAX_RECORDS) records.push({ text: lines.slice(Math.max(0, k - 3), k + 4).join('\n') }); });
    return { title: path.basename(i.rel), records };
  },
});

// Folder: entries whose names carry the date, else the listing.
adapters.push({
  name: 'folder',
  test: (i) => i.isDir,
  run(i, { date }) {
    const entries = fs.readdirSync(i.abs).sort();
    const byName = entries.filter((n) => n.includes(date));
    // Drive folders are cited by the day a file was last modified.
    const byMtime = byName.length ? [] : entries.filter((n) => { try { return localDate(fs.statSync(path.join(i.abs, n)).mtime) === date; } catch { return false; } });
    const hits = byName.length ? byName : byMtime;
    const list = hits.length ? hits : entries.slice(0, 80);
    const note = byName.length ? `${byName.length} entries named for that day` : byMtime.length ? `${byMtime.length} entries last modified that day` : `${entries.length} entries; none named for or modified that day`;
    return { title: path.basename(i.rel) + '/', note, records: list.map((n) => { let st = null; try { st = fs.statSync(path.join(i.abs, n)); } catch {} return { text: n, meta: st ? { modified: localDate(st.mtime), size: st.isDirectory() ? 'folder' : `${Math.round(st.size / 1024)} KB` } : {} }; }) };
  },
});

// ---- mbox index ---------------------------------------------------------------------------------------------
// Streams the file once in Latin-1 (one char per byte, so string offsets are byte offsets) and records
// offset, length, date, subject, sender for each "From <id>@xxx" message. Cached on disk beside the viewer.

function decodeMime(s) {
  if (!s) return '';
  const raw = Buffer.from(s, 'latin1').toString('utf8'); // headers may hold raw UTF-8
  return raw.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, cs, enc, text) => {
    try {
      const buf = enc.toUpperCase() === 'B' ? Buffer.from(text, 'base64') : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (__, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
      return buf.toString(/utf-?8/i.test(cs) ? 'utf8' : 'latin1');
    } catch { return text; }
  }).replace(/\s+/g, ' ').trim();
}
const fromName = (v) => { const m = decodeMime(v).match(/^"?([^"<]*?)"?\s*<([^>]+)>/); return m ? (m[1].trim() || m[2]) : decodeMime(v); };

class MboxIndex {
  constructor(abs, dataDir, log) {
    this.abs = abs; this.log = log; this.status = 'idle'; this.progress = 0; this.byDate = new Map(); this.count = 0;
    this.cacheFile = path.join(dataDir, 'mbox-' + require('crypto').createHash('sha1').update(abs).digest('hex').slice(0, 10) + '.json');
  }
  ensure() {
    if (this.status !== 'idle') return;
    const st = fs.statSync(this.abs);
    const key = `${st.size}:${st.mtimeMs}`;
    try {
      const j = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (j.key === key) { this.load(j.items); return; }
    } catch {}
    this.status = 'building'; this.progress = 0;
    this.build(st, key).catch((e) => { this.log(`mbox index failed: ${e.message}`); this.status = 'idle'; });
  }
  load(items) { this.byDate = new Map(); this.count = items.length; for (const m of items) { if (!this.byDate.has(m.d)) this.byDate.set(m.d, []); this.byDate.get(m.d).push(m); } this.status = 'ready'; }
  async build(st, key) {
    const t0 = Date.now(); const items = [];
    let pos = 0; let cur = null; // cur: { o, headers: [] , inHeaders, sep }
    const finish = (end) => {
      if (!cur) return;
      const h = {};
      for (const line of cur.headers) { const i = line.indexOf(':'); if (i > 0) { const k = line.slice(0, i).toLowerCase(); if (!h[k]) h[k] = line.slice(i + 1).trim(); } }
      const d = anyDate(h.date) || (cur.sep ? new Date(cur.sep) : null);
      if (d && !isNaN(d)) items.push({ o: cur.o, l: end - cur.o, d: own(d).day, t: own(d).time, s: decodeMime(h.subject || '(no subject)').slice(0, 160), f: fromName(h.from || '').slice(0, 80), to: fromName(h.to || '').slice(0, 80), lb: (h['x-gmail-labels'] || '').slice(0, 80) });
      cur = null;
    };
    // Work on Buffers, not strings: V8 keeps a sliced string's parent alive, so slicing lines out of
    // each chunk's string would pin every chunk of the file in memory. Buffer.toString copies.
    const stream = fs.createReadStream(this.abs, { highWaterMark: 4 << 20 });
    let carryBuf = Buffer.alloc(0);
    for await (const chunk of stream) {
      const buf = carryBuf.length ? Buffer.concat([carryBuf, chunk]) : chunk;
      const base = pos - carryBuf.length; // file offset of buf[0]
      let start = 0;
      for (;;) {
        if (cur && !cur.inHeaders) {
          // Inside a body: jump straight to the next separator instead of touching every line.
          const next = buf.indexOf('\nFrom ', Math.max(0, start - 1), 'latin1');
          if (next < 0) { start = buf.length; break; }
          start = next + 1;
        }
        const nl = buf.indexOf(10, start);
        if (nl < 0) break;
        const line = buf.toString('latin1', start, nl);
        const lineOffset = base + start;
        if (line.startsWith('From ') && /^From \d+@xxx /.test(line)) { finish(lineOffset); cur = { o: lineOffset, headers: [], inHeaders: true, sep: line.replace(/^From \d+@xxx /, '') }; }
        else if (cur && cur.inHeaders) { if (line === '' || line === '\r') cur.inHeaders = false; else if (/^[ \t]/.test(line) && cur.headers.length) cur.headers[cur.headers.length - 1] += ' ' + line.trim(); else if (cur.headers.length < 400) cur.headers.push(line); }
        start = nl + 1;
      }
      // Keep the unfinished tail: a partial line, or a few bytes in case "\nFrom " straddles two chunks.
      const keepFrom = cur && !cur.inHeaders ? Math.max(start, buf.length - 8) : start;
      carryBuf = Buffer.from(buf.subarray(keepFrom));
      pos += chunk.length;
      this.progress = Math.min(0.99, pos / st.size);
    }
    finish(st.size);
    this.log(`mbox indexed: ${items.length} messages in ${Math.round((Date.now() - t0) / 1000)} s`);
    try { fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true }); fs.writeFileSync(this.cacheFile, JSON.stringify({ key, items })); } catch (e) { this.log(`mbox index not cached: ${e.message}`); }
    this.load(items);
  }
  // One message's readable text: headers plus the best text part, decoded.
  read(offset, length) {
    const fd = fs.openSync(this.abs, 'r');
    const buf = Buffer.alloc(Math.min(length, 4 << 20));
    try { fs.readSync(fd, buf, 0, buf.length, offset); } finally { fs.closeSync(fd); }
    const raw = buf.toString('latin1');
    const sep = raw.search(/\r?\n\r?\n/);
    const headerText = raw.slice(0, sep).replace(/\r?\n[ \t]+/g, ' ');
    const headers = {};
    for (const line of headerText.split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) { const k = line.slice(0, i).toLowerCase(); if (!headers[k]) headers[k] = line.slice(i + 1).trim(); } }
    const body = raw.slice(sep).replace(/^\r?\n\r?\n/, '');
    const text = bestText(headers['content-type'] || 'text/plain', headers['content-transfer-encoding'] || '', body, 0);
    return { subject: decodeMime(headers.subject || ''), from: decodeMime(headers.from || ''), to: decodeMime(headers.to || ''), date: headers.date || '', labels: headers['x-gmail-labels'] || '', text: (text || '(no readable text part)').slice(0, 30000) };
  }
}
function decodeBody(body, enc, charset) {
  let bytes;
  if (/base64/i.test(enc)) bytes = Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  else if (/quoted-printable/i.test(enc)) bytes = Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
  else bytes = Buffer.from(body, 'latin1');
  return bytes.toString(/utf-?8/i.test(charset || '') ? 'utf8' : 'latin1');
}
function bestText(ctype, enc, body, depth) {
  const type = ctype.split(';')[0].trim().toLowerCase();
  const charset = (ctype.match(/charset="?([^";]+)/i) || [])[1];
  if (type.startsWith('multipart/') && depth < 4) {
    const boundary = (ctype.match(/boundary="?([^";]+)"?/i) || [])[1];
    if (!boundary) return '';
    const parts = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?\\r?\\n`));
    let html = '';
    for (const part of parts.slice(1)) {
      const sep = part.search(/\r?\n\r?\n/); if (sep < 0) continue;
      const ph = {}; for (const line of part.slice(0, sep).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) ph[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim(); }
      const t = bestText(ph['content-type'] || 'text/plain', ph['content-transfer-encoding'] || '', part.slice(sep).replace(/^\r?\n\r?\n/, ''), depth + 1);
      if (t && (ph['content-type'] || '').toLowerCase().startsWith('text/plain')) return t;
      if (t && !html) html = t;
    }
    return html;
  }
  if (type === 'text/plain') return decodeBody(body, enc, charset).trim();
  if (type === 'text/html') return stripTags(decodeBody(body, enc, charset).replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '')).replace(/\n{3,}/g, '\n\n').trim();
  return '';
}

// ---- public API ---------------------------------------------------------------------------------------------------

const MAX_MAIL = 64e6;   // one message; a longer range is not something the viewer asked for
function createSources(rawDir, { dataDir, log = () => {}, aliases = () => ({}) } = {}) {
  const mboxes = new Map();
  const ctx = { mbox: { get(abs) { if (!mboxes.has(abs)) mboxes.set(abs, new MboxIndex(abs, dataDir, log)); const m = mboxes.get(abs); m.ensure(); return m; } } };
  return {
    lookup({ src, date, label = '', id = null }) {
      const info = resolveCitation(rawDir, src, aliases());
      if (!info) return { error: 'That citation does not point inside the raw folder.' };
      const base = { file: info.rel, exists: info.exists, size: info.size, isDir: info.isDir };
      if (!info.exists) return { ...base, note: `Not on this machine: ${path.join(rawDir, info.rel)}`, records: [] };
      const a = adapters.find((x) => x.test(info, { date, label }));
      if (!a) return { ...base, kind: 'file', note: 'No adapter for this file type yet.', records: [] };
      try {
        const r = a.run(info, { date, label, id: id || info.id }, ctx);
        const total = r.records.length;
        // A record one of the readers here made has no plugin or id to be known by: a comment on it keeps the
        // reader's name, the time shown and how the text starts. (None inside a conversation that was clicked
        // open: reopening the line wouldn't show those records.)
        const records = r.records.slice(0, MAX_RECORDS).map((rec) => (rec.ref || id ? rec : { ...rec, ref: { kind: r.kind || a.name, time: rec.time || null } }));
        return { ...base, kind: r.kind || a.name, title: r.title || path.basename(info.rel), note: r.note || null, building: r.building || false, progress: r.progress || 0, whole: r.whole || false, total, truncated: total > MAX_RECORDS, records };
      } catch (e) {
        log(`source adapter ${a.name} failed for ${info.rel}: ${e.message}`);
        return { ...base, kind: a.name, note: `Could not read this file: ${e.message}`, records: [] };
      }
    },
    mail({ src, offset, length }) {
      const info = resolveCitation(rawDir, src, aliases());
      if (!info || !info.exists || !/\.mbox$/i.test(info.rel)) return null;
      const idx = ctx.mbox.get(info.abs);
      if (idx.status !== 'ready') return null;
      if (!(idx.byDate.size && Number.isInteger(offset) && Number.isInteger(length) && offset >= 0 && length > 0 && length <= MAX_MAIL && offset + length <= info.size)) return null;
      return idx.read(offset, length);
    },
    status() { return [...mboxes.values()].map((m) => ({ file: m.abs, status: m.status, progress: m.progress, messages: m.count })); },
    // 'content' for a plugin whose record ids are positions in its export (docs/plugins.md), else 'id'
    identity(pluginId) {
      try { const p = (loaded.plugins || findPlugins()).get(pluginId); return p && p.identity === 'content' ? 'content' : 'id'; } catch { return 'content'; }
    },
  };
}

module.exports = { createSources, resolveCitation, anyDate, parseCsv, fixMojibake };
