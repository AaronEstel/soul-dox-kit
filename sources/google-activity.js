// Google Takeout's "My Activity" (HTML export), in _raw/google/extracted/Takeout/My Activity/<product>/MyActivity.html,
// one product at a time: Search, Image and Video Search, Maps, Gemini, Play Store app use, Assistant, Discover, the
// browsing Google's ad and analytics tags recorded, Shopping, Flights, Hotels, Gmail and Drive searches and the small
// products. Left out: Chrome (Takeout's Chrome history has it), YouTube watches (youtube.js; only likes,
// subscriptions and shares are here), Takeout itself. Times are the account's wall clock (config.timezone).
// Never full URLs or query strings (site and page instead); Maps directions keep only the destination's place name
// or town, never the starting point, street numbers or coordinates.

const fs = require('fs');
const path = require('path');

// ---- parsing ----------------------------------------------------------------
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
let NY;
const clock = (tz) => (NY ||= new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
function easternToUtc(y, m, d, h, min, s, tz) {
  clock(tz);
  const want = Date.UTC(y, m, d, h, min, s);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(NY.formatToParts(new Date(guess)).map(x => [x.type, x.value]));
    guess += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, s);
  }
  return guess;
}
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;|&emsp;/g, ' ').replace(/[  ]/g, ' ');
const clean = (s) => decode(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const DATE_RE = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}):(\d{2}) ([AP]M)(?: ([A-Z]{2,5})\b)?/;
// Takeout writes every time of an export in the zone and daylight-saving state of the day it was made ("EDT" on a
// February entry of a May export, "EST" on a July entry of a December one). So the label is a fixed offset, and
// the same moment reads an hour apart in two exports: the label is what places it. An unknown label (or none)
// falls back to the account's zone with its own daylight saving.
const FIXED = { UTC: 0, GMT: 0, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8, HST: -10, BST: 1, CET: 1, CEST: 2 };
const stampToUtc = (y, m, d, h, min, s, label, tz) => (label in FIXED ? Date.UTC(y, m, d, h, min, s) - FIXED[label] * 3600e3 : easternToUtc(y, m, d, h, min, s, tz));

function parseFile(file, tz) {
  const html = fs.readFileSync(file, 'utf8');
  const out = [];
  for (const cell of html.split('<div class="outer-cell').slice(1)) {
    const body = (cell.match(/mdl-typography--body-1">([\s\S]*?)<\/div>/) || [])[1];
    if (!body) continue;
    const segs = body.split(/<br\s*\/?>/).map(clean).filter(Boolean);
    const di = segs.findIndex(s => DATE_RE.test(s));
    if (di < 0) continue;
    const t = segs[di].match(DATE_RE);
    let h = +t[4] % 12; if (t[7] === 'PM') h += 12;
    const ms = stampToUtc(+t[3], MONTHS[t[1]], +t[2], h, +t[5], +t[6], t[8] || '', tz);
    const head = segs.slice(0, di);
    const first = head[0] || '';
    const verb = (first.match(/^([A-Z][a-z]+)/) || [])[1] || '';
    const link = clean((body.match(/<a [^>]*>([\s\S]*?)<\/a>/) || [])[1] || '');
    out.push({ ms, verb, first, head, link });
  }
  return out;
}

// Older entries carry a raw URL instead of a title: show "site: page", never the query string.
const BARE_URL = /^[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*$/i;   // "site.com/path" with no scheme (Google Analytics entries)
function prettyUrl(text) {
  if (!/^(https?:\/\/|www\.)/i.test(text) && !BARE_URL.test(text)) return text;
  try {
    const u = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text);
    const host = u.hostname.replace(/^(www|m|en)\./, '').replace(/^(www|m)\./, '');
    let seg = u.pathname.split('/').filter(Boolean).pop() || '';
    try { seg = decodeURIComponent(seg); } catch (e) {}
    seg = seg.replace(/\.(html?|aspx?|php|jsp)$/i, '').replace(/[_+]/g, ' ').replace(/-/g, ' ').trim();
    if (/^\d+$/.test(seg) || seg.length < 3 || /^(c )?[0-9a-f]{8,}$/i.test(seg) || /^B0[0-9A-Z]{8}$/.test(seg)) seg = '';   // drop ids, session-looking segments, Amazon product codes
    if (/(^|\.)google\.com$/.test(host) && /^maps/.test(u.hostname)) return 'Google Maps place';
    const site = /wikipedia\.org$/.test(host) ? 'Wikipedia' : host;
    return seg ? `${site}: ${seg.slice(0, 70)}` : site;
  } catch (e) { return text.replace(/\?.*$/, ''); }
}
const after = (s, re) => s.replace(re, '').trim();
const capList = (items, max, quote) => {
  const u = [...new Set(items.filter(Boolean))];
  const shown = u.slice(0, max).map(x => quote ? `"${x}"` : x);
  return shown.join(quote ? ', ' : '; ') + (u.length > max ? `; and ${u.length - max} more` : '');
};
const trim = (s, n) => s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;

// Maps directions: keep the destination's place name, or its town, never addresses or the origin
function mapsDestination(e) {
  const segs = [after(e.first, /^Directions to\s*/), ...e.head.slice(1)].filter(s => !/^(Current location|Your location)$/i.test(s));
  if (segs.some(s => /^Home\b/i.test(s))) return 'home';
  if (segs.some(s => /^Work\b/i.test(s))) return 'work';
  const cand = segs[segs.length - 1] || '';
  const pieces = cand.split(/[,(]/).map(s => s.replace(/\)/g, '').trim()).filter(Boolean);
  const isAddressy = (p) => /\d/.test(p) || /@/.test(p);
  const isState = (p) => /^[A-Z]{2}( \d{5}(-\d{4})?)?$/.test(p) || /^(USA|United States)$/i.test(p);
  const name = pieces[0] && !isAddressy(pieces[0]) && !isState(pieces[0]) ? pieces[0] : '';
  const town = pieces.slice(1).find(p => /[A-Za-z]/.test(p) && !isAddressy(p) && !isState(p));
  if (name) return town && town !== name ? `${name} (${town})` : name;
  return town ? `somewhere in ${town}` : '';
}

// ---- products ---------------------------------------------------------------
// Each handler takes one day's entries and returns lines (without the Source suffix).
const searched = (es, prefix = /^Searched for\s*/) => es.filter(e => e.verb === 'Searched').map(e => e.link || after(e.first, prefix));
const PRODUCTS = [
  { dir: 'Search', day: (es) => {
      const out = [];
      const s = searched(es); if (s.length) out.push(`**Google searches** (${s.length}): ${capList(s, 30, true)}`);
      const v = es.filter(e => e.verb === 'Visited' || e.verb === 'Viewed').map(e => prettyUrl(e.link || after(e.first, /^(Visited|Viewed)\s*/)));
      if (v.length) out.push(`**Opened from Google** (${v.length}): ${capList(v, 15)}`);
      return out; } },
  { dir: 'Image Search', day: (es) => {
      const out = [];
      const s = searched(es); if (s.length) out.push(`**Google Images searches** (${s.length}): ${capList(s, 30, true)}`);
      const v = es.filter(e => e.verb === 'Visited' || e.verb === 'Viewed').map(e => prettyUrl(e.link || after(e.first, /^(Visited|Viewed)( image from)?\s*/)));
      if (v.length) out.push(`**Opened from Google Images** (${v.length}): ${capList(v, 15)}`);
      return out; } },
  { dir: 'Video Search', day: (es) => { const s = searched(es); return s.length ? [`**Google Videos searches** (${s.length}): ${capList(s, 30, true)}`] : []; } },
  { dir: 'AI Mode', day: (es) => { const s = searched(es); return s.length ? [`**Google AI Mode** (${s.length}): ${capList(s, 20, true)}`] : []; } },
  { dir: 'Maps', day: (es) => {
      const bits = [];
      const s = searched(es); if (s.length) bits.push(`searched ${capList(s, 15, true)}`);
      const d = es.filter(e => e.verb === 'Directions').map(mapsDestination); if (d.filter(Boolean).length) bits.push(`directions to ${capList(d, 10)}`);
      const viewed = es.filter(e => !['Searched', 'Directions', 'Explored', 'Used', 'Answered', 'Shared', 'Saved'].includes(e.verb) && !/^\d+ notification/.test(e.first))
        .map(e => prettyUrl(after(e.first, /^Viewed\s*(area around|area)?\s*/))).filter(x => x && !/^\d/.test(x) && !/@/.test(x) && x !== 'Google Maps place');
      if (viewed.length) bits.push(`looked at ${capList(viewed, 12)}`);
      const saved = es.filter(e => e.verb === 'Saved' || e.verb === 'Shared').map(e => e.first); if (saved.length) bits.push(capList(saved, 5));
      return bits.length ? [`**Google Maps**: ${bits.join('; ')}`] : []; } },
  { dir: 'Gemini Apps', day: (es) => {
      const p = es.filter(e => e.verb === 'Prompted').sort((a, b) => a.ms - b.ms).map(e => trim(after(e.first, /^Prompted\s*/), 160) + (e.head.some(s => /generated image/.test(s)) ? ' [image]' : ''));
      return p.length ? [`**Gemini** (${p.length} prompt${p.length > 1 ? 's' : ''}): ${capList(p, 12, true)}`] : []; } },
  { dir: 'Google Play Store', day: (es) => {
      const out = [];
      const used = es.filter(e => e.verb === 'Used').map(e => after(e.first, /^Used\s*/)).filter(a => !/^[a-z]+(\.[a-z0-9_]+){2,}$/i.test(a) && !/One UI Home|Launcher|System UI|Android System/i.test(a));
      if (used.length) out.push(`**Phone apps used** (${new Set(used).size}): ${capList(used, 25)}`);
      const s = searched(es); if (s.length) out.push(`**Play Store searches**: ${capList(s, 15, true)}`);
      const inst = es.filter(e => /^(Installed|Apps installed|Purchased|Bought)/.test(e.first)).map(e => e.first); if (inst.length) out.push(`**Play Store**: ${capList(inst, 10)}`);
      return out; } },
  { dir: 'Assistant', day: (es) => {
      const bits = es.filter(e => ['Said', 'Set', 'Asked', 'Opened', 'Played'].includes(e.verb) && !/^Opened an Assistant notification/.test(e.first)).sort((a, b) => a.ms - b.ms).map(e => e.first);
      return bits.length ? [`**Google Assistant**: ${capList(bits, 15)}`] : []; } },
  { dir: 'Android', day: (es) => {
      const v = es.filter(e => e.verb === 'Viewed').map(e => prettyUrl(e.link || after(e.first, /^Viewed\s*/)));
      return v.length ? [`**Viewed on Android** (${v.length}): ${capList(v, 15)}`] : []; } },
  { dir: 'Discover', day: (es) => {
      const v = es.filter(e => e.verb === 'Visited').map(e => after(e.first, /^Visited\s*/));
      return v.length ? [`**Read from Google Discover** (${v.length}): ${capList(v, 15)}`] : []; } },
  // Ads and Analytics record pages visited on sites that use Google's ad or analytics tags: browsing history by another name
  { dir: ['Ads', 'Google Analytics'], label: 'Ads + Google Analytics', day: (es) => {
      const AD_NOISE = /(googleapis|googlesyndication|doubleclick|googletagmanager|gstatic|imasdk|safeframe|adservice|amazon-adsystem|criteo|(^|\.)ex\.co|google-b\d+\.com)/i;
      const v = es.filter(e => e.verb === 'Visited').map(e => e.link || after(e.first, /^Visited\s*/)).filter(x => !AD_NOISE.test(x)).map(prettyUrl);
      const s = searched(es);
      const out = [];
      if (v.length) out.push(`**Web pages (logged by Google ads/analytics)** (${new Set(v).size}): ${capList(v, 15)}`);
      if (s.length) out.push(`**Searches (logged by Google ads)**: ${capList(s, 15, true)}`);
      return out; } },
  { dir: 'Shopping', day: (es) => {
      const v = es.filter(e => e.verb === 'Viewed').map(e => after(e.first, /^Viewed\s*/)); const s = searched(es);
      const bits = []; if (v.length) bits.push(`viewed ${capList(v, 12)}`); if (s.length) bits.push(`searched ${capList(s, 10, true)}`);
      return bits.length ? [`**Google Shopping**: ${bits.join('; ')}`] : []; } },
  { dir: 'Flights', day: (es) => { const s = es.filter(e => /^(Searched|Viewed)/.test(e.first)).map(e => after(e.first, /^(Searched for|Viewed)\s*/)); return s.length ? [`**Google Flights**: ${capList(s, 10)}`] : []; } },
  { dir: 'Hotels', day: (es) => { const s = es.filter(e => /^(Searched|Visited|Viewed)/.test(e.first)).map(e => e.link ? after(e.first, /^(Visited|Viewed)\s*/) || e.link : after(e.first, /^Searched for\s*/)); return s.length ? [`**Google Travel**: ${capList(s, 10, false)}`] : []; } },
  { dir: 'Gmail', day: (es) => { const s = searched(es); return s.length ? [`**Gmail searches**: ${capList(s, 15, true)}`] : []; } },
  { dir: 'Drive', day: (es) => { const s = searched(es); return s.length ? [`**Google Drive searches**: ${capList(s, 15, true)}`] : []; } },
  { dir: 'YouTube', day: (es) => {
      const bits = es.filter(e => ['Liked', 'Subscribed', 'Shared', 'Joined', 'Disliked'].includes(e.verb)).map(e => trim(e.first, 140));
      return bits.length ? [`**YouTube**: ${capList(bits, 12)}`] : []; } },
  { dir: 'Google Lens', day: (es) => es.length ? [`**Google Lens**: used ${es.length} time${es.length > 1 ? 's' : ''}`] : [] },
  { dir: 'Google Play Games', day: (es) => { const b = es.filter(e => /^(Played|Achievement)/.test(e.first)).map(e => e.first); return b.length ? [`**Google Play Games**: ${capList(b, 10)}`] : []; } },
  ...['Books', 'Google Play Books', 'Help', 'Developers', 'Google Translate', 'Google Arts & Culture', 'Finance', 'Google Store', 'Google Play Movies & TV', 'Voice Match'].map(dir => ({
    dir, day: (es) => {
      const b = es.map(e => prettyUrl(e.link && /^(Visited|Viewed|Read)/.test(e.verb) ? e.link : e.first)).map(x => trim(x, 120));
      return b.length ? [`**Google ${dir.replace(/^Google /, '')}**: ${capList(b, 10)}`] : [];
    } })),
];

const BASE = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'My Activity');
// coordinates pin exact places (searches like "39.18,-86.54"); kept out
const COORDS = /-?\d{1,3}\.\d{3,}(?:,\s*|\s+)-?\d{1,3}\.\d{3,}/g;

module.exports = {
  id: 'google-activity',
  name: 'Google My Activity',
  describe: 'Google Takeout → My Activity (HTML); unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/My Activity',
  detect: (ctx) => fs.existsSync(BASE(ctx)),
  dedupe: 'file',   // these lines get cleaned by hand (addresses typed into Maps): a day citing a product's file has had its lines
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    for (const [pi, p] of PRODUCTS.entries()) {
      const dirs = Array.isArray(p.dir) ? p.dir : [p.dir];
      const srcs = dirs.filter((d) => fs.existsSync(path.join(BASE(ctx), d, 'MyActivity.html'))).map((d) => ctx.rel(path.join(BASE(ctx), d, 'MyActivity.html')));
      for (const dir of dirs) {
        const file = path.join(BASE(ctx), dir, 'MyActivity.html');
        if (!fs.existsSync(file)) continue;
        for (const [i, e] of parseFile(file, ctx.config.timezone).entries()) {
          yield { id: `${dir}:${i}`, kind: 'activity', time: e.ms, text: e.first, data: { product: pi, e }, ref: { file: srcs.join(', ') } };
        }
      }
    }
  },

  // each product's handler makes the day's lines ("**Google searches** (3): …") from its entries
  lines(records) {
    const by = new Map();
    for (const r of records) (by.get(r.data.product) || by.set(r.data.product, []).get(r.data.product)).push(r);
    const out = [];
    for (const [pi, rs] of [...by].sort((a, b) => a[0] - b[0])) {
      for (const l of PRODUCTS[pi].day(rs.map((r) => r.data.e).sort((a, b) => a.ms - b.ms))) {
        const m = l.replace(COORDS, '[coordinates]').match(/^\*\*([^*]+)\*\*([\s\S]*)$/);
        if (m) out.push({ label: m[1], after: m[2], ref: rs[0].ref });
      }
    }
    return out;
  },
};
