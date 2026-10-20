// Links shared, saved and messaged in the archive, and what they pointed to. fetch-links.js visits each one and
// keeps its title, description, publish date and the start of its text, so the archive still says what a link
// was after the page is gone; dead pages come from the Wayback Machine's copy closest to the day the link was
// shared. source-dump.js, the search index and the viewer show it next to the link.
//
// The store is the data repo's links/ folder: one JSONL file per year a link was first seen, a line per URL:
//   { url, first, count, from: [labels], status, final, title, site, description, published, excerpt, via, fetched }
//   status: live | moved (redirected away, e.g. to a home page) | dead | blocked (refused, timed out) | unreadable
//   via:    'page', 'oembed' or 'wayback <timestamp>' (where the title and text came from), null when none
//
// Not fetched, and not stored: anything that may sign in, act or identify someone (logins, resets, unsubscribes,
// confirmations, invites, tokens, payment and share links), private documents and drives, social-network posts
// and profiles (they need a login), map links and house listings (they hold addresses), screenshot and image
// shares, bare media files, and local addresses.

const fs = require('fs');
const path = require('path');
const { maskPII } = require('./pii');
const { redactDeadnames } = require('../redact-deadname');

const URL_RE = /https?:\/\/[^\s<>"'`)\]}*|]+/g;
const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|igshid|mc_cid|mc_eid|ref_src|ref_url|si|feature|pp|s|t|_ga|yclid|msclkid|share_id|smid|cmpid)$/i;

const SKIP_HOST = /(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com|instagram\.com|threads\.net|twitter\.com|x\.com|t\.co|tiktok\.com|tiktokv\.com|linkedin\.com|snapchat\.com|discord\.com|discord\.gg|discordapp\.com|discordapp\.net|docs\.google\.com|drive\.google\.com|mail\.google\.com|calendar\.google\.com|meet\.google\.com|photos\.google\.com|photos\.app\.goo\.gl|maps\.app\.goo\.gl|accounts\.google\.com|myaccount\.google\.com|zoom\.us|teams\.microsoft\.com|onedrive\.live\.com|1drv\.ms|dropbox\.com|box\.com|wetransfer\.com|icloud\.com|paypal\.com|paypal\.me|venmo\.com|cash\.app|chat\.openai\.com|chatgpt\.com|claude\.ai|grok\.com|gemini\.google\.com|imgur\.com|i\.redd\.it|v\.redd\.it|preview\.redd\.it|redd\.it|giphy\.com|tenor\.com|gfycat\.com|pbs\.twimg\.com|video\.twimg\.com|ytimg\.com|googleusercontent\.com|fbcdn\.net|cdninstagram\.com|tumblr\.com|onlyfans\.com|patreon\.com|venmo\.com|calendly\.com|slack\.com|images\.app\.goo\.gl|gyazo\.com|prnt\.sc|share\.google|g\.co|zillow\.com|realtor\.com|redfin\.com|trulia\.com|apartments\.com|homes\.com|hotpads\.com|zumper\.com|rent\.com|artb\.art|zap\.buzz|zulipchat\.com|signal\.me|wa\.me|whatsapp\.com|t\.me|telegram\.me)$/i;
const SKIP_PATH = /(log-?in|sign-?in|sign-?up|signon|oauth|\bauth\b|authorize|token|passw|reset|unsubscribe|opt-?out|confirm|verif|activate|magic|invite|session|\botp\b|2fa|checkout|\bcart\b|\/account|billing|payment|wallet|\/settings|\/u\/|\/user\/|\/users\/|\/profile|\/maps\b|\/@[\w.-]+\/?$|\/channel\/|\/c\/[\w-]+\/?$)/i;
// Rentals and real estate beyond the big listing sites in SKIP_HOST: property managers, apartment complexes,
// realty offices, Craigslist housing sections, and any path that spells out a street address.
const LISTING_HOST = /(^|\.)(tenantturner\.com|appfolio\.com|rentcafe\.com|buildium\.com|rentmanager\.com|showmojo\.com|rently\.com|ziprent\.com|loopnet\.com|remax\.com|century21\.com|coldwellbanker\.com|kw\.com|compass\.com|movoto\.com|padmapper\.com|rentals\.com|avail\.co|turbotenant\.com|avaloncommunities\.com|equityapartments\.com)$|apts?\b|apartments|apartment(guide|list|finder)|realty|realtors?\b|propert(y|ies)|\bpm\w*\.com$|^www\.ipm|homes?for(rent|sale)/i;
const LISTING_PATH = /\/apartments\/|rental\.php|\/rentals?\/(details|listing|property|unit)|listing\.aspx|\/homedetails\/|\/for-(rent|sale)\/|\/property\/\d/i;
const CRAIGSLIST_HOUSING =/^\/(?:[a-z]{3}\/)?(apa|hhh|roo|sub|rea|reb|reo|vac|off|prk|sha|swp)\//;
const ADDRESS_PATH = /\b\d{2,6}[-_+](?:[nsew][-_+])?[a-z]+(?:[-_+][a-z]+)?[-_+](?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|court|ct|boulevard|blvd|way|place|pl|circle|cir|terrace|ter|highway|hwy|parkway|pkwy|trail|trl)\b|\b[a-z]+[-_](?:street|avenue|road|lane|drive|court|boulevard|circle|terrace)[-_]\d{2,6}\b/i;
const SKIP_PARAM =/^(key|api_?key|token|access_token|code|sig|signature|auth|secret|session|sid|ticket|otp|email|e|phone|uid|user_?id)$/i;
const MEDIA = /\.(jpe?g|png|gif|gifv|webp|bmp|svg|heic|mp4|webm|mov|m4v|avi|mp3|m4a|wav|ogg|flac|zip|rar|7z|exe|msi|dmg|apk|iso|torrent)$/i;

// Unwrap redirectors, drop tracking parameters and fragments, and normalize YouTube links; null if it's not
// something to keep (see the rules above)
function normalize(raw) {
  let s = raw.replace(/&amp;/g, '&');
  // trailing punctuation and brackets from the text around it ("[https://…]", "(see https://…)."), but not the
  // closing parenthesis of a link that has its own, like a Wikipedia title "Foo_(bar)"
  for (let m; (m = s.match(/(?:[.,;:!?'"’”\]>]|%5[Dd]|%29|\))$/)); ) {
    if (m[0] === ')' && (s.match(/\(/g) || []).length >= (s.match(/\)/g) || []).length) break;
    s = s.slice(0, -m[0].length);
  }
  let u;
  try { u = new URL(s); } catch { return null; }
  for (let i = 0; i < 3; i++) {   // l.facebook.com/l.php?u=, google.com/url?q=, out.reddit.com/?url=
    const inner = /(^|\.)(l\.facebook\.com|lm\.facebook\.com|l\.messenger\.com|l\.instagram\.com|l\.wl\.co)$/.test(u.hostname) ? u.searchParams.get('u')
      : /(^|\.)google\.[a-z.]+$/.test(u.hostname) && u.pathname === '/url' ? (u.searchParams.get('q') || u.searchParams.get('url'))
      : /^out\.reddit\.com$/.test(u.hostname) ? u.searchParams.get('url') : null;
    if (!inner) break;
    try { u = new URL(inner); } catch { return null; }
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port && !/^(80|443)$/.test(u.port)) return null;
  const host = u.hostname.toLowerCase().replace(/^m\./, '').replace(/^mobile\./, '');
  if (!host.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || /\.(local|lan|home|internal|localhost)$/.test(host)) return null;
  if (host === 'youtu.be' && u.pathname.length > 1) return `https://www.youtube.com/watch?v=${u.pathname.slice(1).split('/')[0]}`;
  if (/(^|\.)youtube\.com$/.test(host)) {
    const v = u.searchParams.get('v');
    if (u.pathname === '/watch' && v) return `https://www.youtube.com/watch?v=${v}`;
    const short = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
    if (short) return `https://www.youtube.com/watch?v=${short[1]}`;
  }
  if (/(^|\.)google\.[a-z.]+$/.test(host) && /^\/(maps|search|url)/.test(u.pathname)) return null;
  if (SKIP_HOST.test(host) || MEDIA.test(u.pathname) || SKIP_PATH.test(u.pathname)) return null;
  if (LISTING_HOST.test(host) || LISTING_PATH.test(u.pathname) ||(/craigslist\.org$/.test(host) && CRAIGSLIST_HOUSING.test(u.pathname)) || ADDRESS_PATH.test((() => { try { return decodeURIComponent(u.pathname); } catch { return u.pathname; } })())) return null;
  for (const k of [...u.searchParams.keys()]) {
    if (SKIP_PARAM.test(k)) return null;
    if (TRACKING.test(k)) u.searchParams.delete(k);
  }
  u.hash = '';
  u.hostname = host;
  const out = u.toString();
  // a link that carries an email address, phone number or the like stays out of the archive
  return maskPII(out) === out ? out : null;
}
const keep = (u) => normalize(u) !== null;

// [{ url, raw, date, label }] from every passage text with a date
function linksIn(text, date, label) {
  const out = [];
  for (const raw of text.match(URL_RE) || []) {
    const url = normalize(raw);
    if (url) out.push({ url, date, label });
  }
  return out;
}

// ── the store ──
function storeDir(DATA) { return path.join(DATA, 'links'); }
function loadStore(DATA) {
  const dir = storeDir(DATA), map = new Map();
  if (!fs.existsSync(dir)) return map;
  for (const f of fs.readdirSync(dir).filter((f) => /^\d{4}\.jsonl$/.test(f)).sort()) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const e = JSON.parse(line); map.set(e.url, e); } catch { /* a torn line from an interrupted write */ }
    }
  }
  return map;
}
function saveStore(DATA, map) {
  const dir = storeDir(DATA);
  fs.mkdirSync(dir, { recursive: true });
  const byYear = new Map();
  for (const e of map.values()) {
    const y = (e.first || '0000').slice(0, 4);
    (byYear.get(y) || byYear.set(y, []).get(y)).push(e);
  }
  for (const [y, list] of byYear) {
    list.sort((a, b) => (a.url < b.url ? -1 : 1));
    const file = path.join(dir, `${y}.jsonl`), tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, list.map((e) => JSON.stringify(e)).join('\n') + '\n');
    fs.renameSync(tmp, file);
  }
}

// ── reading a page ──
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', laquo: '«', raquo: '»', eacute: 'é', egrave: 'è', aacute: 'á', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü', ouml: 'ö', auml: 'ä', ccedil: 'ç', times: '×' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return NAMED[e.toLowerCase()] ?? m;
});
const squash = (s) => decode(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}…` : s || null);

function meta(html, ...names) {
  for (const n of names) {
    const re = new RegExp(`<meta\\b[^>]*(?:name|property|itemprop)\\s*=\\s*["']${n}["'][^>]*>`, 'i');
    const tagm = html.match(re);
    if (tagm) { const c = tagm[0].match(/content\s*=\s*("([^"]*)"|'([^']*)')/i); if (c && (c[2] || c[3] || '').trim()) return squash(c[2] ?? c[3]); }
  }
  return null;
}

// HTML -> { title, site, description, published, excerpt }
function readPage(html) {
  // the title and meta tags, after any inline scripts (YouTube puts over 300 KB of them first)
  const head = html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').slice(0, 300000);
  const title = meta(head, 'og:title', 'twitter:title') || squash((head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '') || null;
  const description = meta(head, 'og:description', 'description', 'twitter:description');
  const site = meta(head, 'og:site_name', 'application-name');
  let published = meta(head, 'article:published_time', 'datePublished', 'pubdate', 'publishdate', 'date', 'DC.date.issued');
  if (!published) { const m = head.match(/"datePublished"\s*:\s*"([^"]+)"/); if (m) published = m[1]; }
  if (published) { const d = new Date(published); published = isNaN(d) ? null : d.toISOString().slice(0, 10); }
  let body = html.replace(/<(script|style|noscript|svg|template|iframe|nav|header|footer|aside|form|button|select)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  const main = body.match(/<article\b[\s\S]*?<\/article>/i) || body.match(/<main\b[\s\S]*?<\/main>/i);
  if (main) body = main[0];
  const paras = [];
  let len = 0;
  for (const m of body.matchAll(/<(p|li|h[1-4]|blockquote|pre|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const t = squash(m[2]);
    if (t.length < (m[1].toLowerCase() === 'p' ? 40 : 60)) continue;
    paras.push(t); len += t.length;
    if (len > 1600) break;
  }
  const excerpt = clip(paras.join('\n'), 1500);
  return { title: clip(title, 300), site: clip(site, 100), description: clip(description, 500), published, excerpt };
}

// Parked domains and soft 404s that answer 200
const GONE = /(domain (?:name )?(?:is |may be )?for sale|.[a-z]{2,6} is for sale|hugedomains|domain parking|sedo domain|dan.com|afternic|buy this domain|this domain (?:has expired|is parked)|parked (?:free|domain)|page (?:not found|doesn't exist|does not exist|cannot be found)|404 not found|no longer available|has been removed|video unavailable|account (?:suspended|terminated))/i;

// A bot wall or an app shell instead of the page: the site's bare name, a challenge, an error
const GENERIC = /^(?:amazon(?:\.com)?|reddit|reddit - .{0,40}|spotify(?: – web player)?|pinterest|imdb|instagram|tumblr|just a moment\.*|attention required!.*|access denied|forbidden|403 forbidden|robot check|are you a (?:human|robot)\??|security check|verify you are human|error|oops.*|log ?in|sign in|captcha.*|blocked|request rejected|unsupported browser|loading\.*)$|cloudflare|captcha|are you a robot|unusual traffic/i;

const scrub = (s) => (s ? redactDeadnames(maskPII(s)) : s);

// "… https://example.com/a …" -> "… https://example.com/a [Title — description] …" for links the store has read
function annotate(text, store) {
  if (!store.size || !text.includes('http')) return text;
  return text.replace(URL_RE, (raw) => {
    const url = normalize(raw), e = url && store.get(url);
    if (!e || !(e.title || e.description)) return raw;
    const what = [e.title, e.description && clip(e.description, 200)].filter(Boolean).join(' — ');
    const gone = e.status === 'live' ? '' : `; the page is ${e.status}${e.via && e.via.startsWith('wayback') ? ', this is from an archived copy' : ''}`;
    return `${raw} [${what}${gone}]`;
  });
}

module.exports = { URL_RE, normalize, keep, linksIn, loadStore, saveStore, storeDir, readPage, GONE, GENERIC, scrub, decode, annotate, clip };
