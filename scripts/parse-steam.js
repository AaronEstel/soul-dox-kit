#!/usr/bin/env node
// Parse the owner's Steam data into daily timeline entries. Steam has no single-file export; these were
// scraped from the owner's logged-in browser (see meta/sources.md):
//   _raw/steam/steam-purchase-history.tsv  store.steampowered.com/account/history (2016–2026)
//   _raw/steam/steam-accountdata.json      help.steampowered.com/en/accountdata, all 46 sub-pages
//   _raw/steam/steam-community.json        steamcommunity.com: owned games + playtime, achievements, review, friends
// Steam display names are resolved through meta/aliases.json (platform "Steam"); unmatched names are
// written as "a Steam friend" so no handles reach the archive.

const fs = require('fs');
const path = require('path');
const { maskPII } = require('./lib/pii');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

// _raw/ is gitignored, so from a worktree look upward for it
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const RAW = findRaw();
const STEAM = path.join(RAW, 'steam');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = {
  purchases: '_raw/steam/steam-purchase-history.tsv',
  account: '_raw/steam/steam-accountdata.json',
  community: '_raw/steam/steam-community.json',
};

// ---- people -----------------------------------------------------------------
const PEOPLE = JSON.parse(fs.readFileSync(path.join(DATA, 'meta/aliases.json'), 'utf8'));
const SHORT = config.steam.shortNames; // dossier slug -> the short name used in gift lines
const steamName = new Map();
for (const [slug, v] of Object.entries(PEOPLE)) {
  for (const a of v.aliases || []) if (a.platform === 'Steam') steamName.set(a.name.toLowerCase(), SHORT[slug] || v.canonical || slug);
}
let unmatched = new Set();
const who = (name) => {
  const n = steamName.get(String(name).trim().toLowerCase());
  if (!n) unmatched.add(name);
  return n || 'a Steam friend';
};

// ---- time -------------------------------------------------------------------
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const NY = new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function nyParts(ms) {
  const p = Object.fromEntries(NY.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month - 1, d: +p.day, h: +p.hour, min: +p.minute };
}
// Local wall-clock time (config.timezone) → UTC milliseconds
function easternToUtc(y, m, d, h, min) {
  const want = Date.UTC(y, m, d, h, min);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = nyParts(guess);
    guess += want - Date.UTC(p.y, p.m, p.d, p.h, p.min);
  }
  return guess;
}
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);
function clock(ms) {
  const p = nyParts(ms);
  const h12 = ((p.h + 11) % 12) + 1;
  return `${h12}:${String(p.min).padStart(2, '0')} ${p.h < 12 ? 'AM' : 'PM'}`;
}
// "Oct 13, 2026 @ 10:21pm EDT" or "Jan 4 @ 7:48pm" (current year omitted) → UTC ms
function parseSteamLocal(s, defaultYear) {
  const m = String(s).match(/([A-Z][a-z]{2})\s+(\d{1,2})(?:,\s*(\d{4}))?\s*@\s*(\d{1,2}):(\d{2})\s*([ap]m)/i);
  if (!m) return null;
  let h = +m[4] % 12; if (/pm/i.test(m[6])) h += 12;
  return easternToUtc(m[3] ? +m[3] : defaultYear, MONTHS[m[1]], +m[2], h, +m[5]);
}
// "2026-10-13 01:26:25.163" (account-data tables; UTC) → ms
function parseIsoUtc(s) {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
}
// "Oct 8, 2026" → "2026-10-08"
function parseDay(s) {
  const m = String(s).match(/([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{4})/);
  return m ? `${m[3]}-${String(MONTHS[m[1]] + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
}

// ---- output -----------------------------------------------------------------
const byDate = new Map(); // date → [lines]
const add = (date, line) => { if (!date) return; if (!byDate.has(date)) byDate.set(date, []); byDate.get(date).push(line); };
const list = (arr, max = 8) => {
  const u = [...new Set(arr)];
  const shown = u.slice(0, max);
  const more = u.length - shown.length;
  const joined = shown.length > 1 ? shown.slice(0, -1).join(', ') + ' and ' + shown.at(-1) : shown[0] || '';
  return more > 0 ? `${shown.join(', ')} and ${more} more` : joined;
};
const counted = (arr) => { const c = new Map(); for (const x of arr) c.set(x, (c.get(x) || 0) + 1); return [...c].map(([k, n]) => n > 1 ? `${k} (${n})` : k); };

// ---- purchases --------------------------------------------------------------
const counts = {};
const purchasesFile = path.join(STEAM, 'steam-purchase-history.tsv');
if (fs.existsSync(purchasesFile)) {
  const lines = fs.readFileSync(purchasesFile, 'utf8').split(/\r?\n/).filter(l => l && !l.startsWith('#'));
  const header = lines.shift().split('\t');
  const col = (r, name) => r[header.indexOf(name)] || '';
  for (const line of lines) {
    const r = line.split('\t');
    const date = parseDay(col(r, 'Date'));
    const type = col(r, 'Type');
    const total = col(r, 'Total').replace(/\s*\|\s*Credit/, '');
    const parts = col(r, 'Items').split(' | ').map(s => s.trim()).filter(Boolean);
    if (/Market Transaction/.test(type) || /Wallet Credit/.test(parts.join(' '))) continue;
    const mine = [], gifts = [];
    for (let i = 0; i < parts.length; i++) {
      const next = parts[i + 1] || '';
      const g = next.match(/^Gift sent to (.+)$/);
      if (parts[i] === 'Refund' || /^Gift sent to /.test(parts[i])) continue;
      if (g) { gifts.push({ item: parts[i], to: who(g[1]) }); i++; } else mine.push(parts[i]);
    }
    const ownDedup = mine.filter((x, i) => x !== mine[i - 1]);
    if (/^Refund/.test(type)) { add(date, `- **Steam refund**: ${list(ownDedup.length ? ownDedup : gifts.map(g => g.item))} — ${total} — *Source: ${SRC.purchases}*`); counts.refunds = (counts.refunds || 0) + 1; continue; }
    const giftText = (() => {
      const byPerson = new Map();
      for (const g of gifts) { if (!byPerson.has(g.to)) byPerson.set(g.to, []); byPerson.get(g.to).push(g.item); }
      const byItem = new Map();
      for (const g of gifts) { if (!byItem.has(g.item)) byItem.set(g.item, []); byItem.get(g.item).push(g.to); }
      // "Tricky Towers to Alex, Sam and Robin" when one item went to several people; else "X and Y to Jamie"
      if (byItem.size === 1) return `${[...byItem.keys()][0]} to ${list(counted([...byItem.values()][0]))}`;
      return [...byPerson].map(([p, items]) => `${list(items, 12)} to ${p}`).join('; ');
    })();
    const kind = /In-Game/.test(type) ? 'Steam in-game purchase' : 'Steam purchase';
    if (/In-Game/.test(type)) { add(date, `- **${kind}**: ${ownDedup.join(' — ')} — ${total} — *Source: ${SRC.purchases}*`); counts.purchases = (counts.purchases || 0) + 1; continue; }
    if (gifts.length && !ownDedup.length) add(date, `- **Steam gift**: ${giftText} — ${total} — *Source: ${SRC.purchases}*`);
    else if (gifts.length) add(date, `- **${kind}**: ${list(ownDedup, 20)}; gifted ${giftText} — ${total} — *Source: ${SRC.purchases}*`);
    else add(date, `- **${kind}**: ${list(ownDedup, 20)} — ${total} — *Source: ${SRC.purchases}*`);
    counts.purchases = (counts.purchases || 0) + 1;
  }
}

// ---- account-data pages -----------------------------------------------------
const accountFile = path.join(STEAM, 'steam-accountdata.json');
const exportYear = 2026;
if (fs.existsSync(accountFile)) {
  const pages = JSON.parse(fs.readFileSync(accountFile, 'utf8')).pages;
  const rows = (page, heading) => {
    const p = pages[page]; if (!p) return [];
    const secs = heading ? p.sections.filter(s => s.heading === heading) : p.sections;
    return secs.flatMap(s => s.rows.map(r => Object.fromEntries(s.head.map((h, i) => [h, r[i]]))));
  };

  // Install history (UTC timestamps)
  const installs = new Map();
  for (const r of rows('InstallHistory')) { const t = parseIsoUtc(r['Time Installed']); if (!t) continue; const d = utcDate(t); if (!installs.has(d)) installs.set(d, []); installs.get(d).push({ t, s: `${r['Game or App']} (${clock(t)})` }); }
  for (const [d, xs] of installs) add(d, `- **Steam installs**: ${list(xs.sort((a, b) => a.t - b.t).map(x => x.s), 12)} — *Source: ${SRC.account}*`);

  // Remote Play sessions (local time)
  const rp = new Map();
  for (const r of rows('RemotePlaySessions')) {
    const a = parseSteamLocal(r['Session Started'], exportYear), b = parseSteamLocal(r['Session Ended'], exportYear);
    if (!a) continue; const d = utcDate(a);
    if (!rp.has(d)) rp.set(d, []);
    rp.get(d).push({ t: a, s: `${r['Game or App']}, ${clock(a)}${b ? '–' + clock(b) : ''}${r['Device Type'] ? ' (' + r['Device Type'].toLowerCase() + ')' : ''}` });
  }
  for (const [d, xs] of rp) add(d, `- **Steam Remote Play**: ${xs.sort((x, y) => x.t - y.t).map(x => x.s).join('; ')} — *Source: ${SRC.account}*`);

  // Sign-ins (local time), one line per day
  const logins = new Map();
  for (const r of rows('SteamLoginHistory')) { const t = parseSteamLocal(r['Login Time'], exportYear); if (!t) continue; const d = utcDate(t); if (!logins.has(d)) logins.set(d, []); logins.get(d).push(t); }
  for (const [d, ts] of logins) { ts.sort((a, b) => a - b); add(d, `- **Steam sign-ins**: ${ts.length} (first ${clock(ts[0])}) — *Source: ${SRC.account}*`); }

  // Friend chat (game invites and the odd message)
  const chat = new Map();
  const chatRows = rows('GetFriendMessagesLog');
  const nameCount = new Map();
  for (const r of chatRows) for (const n of [r.Sender, r.Recipient]) nameCount.set(n, (nameCount.get(n) || 0) + 1);
  const self = [...nameCount].sort((a, b) => b[1] - a[1])[0]?.[0];
  for (const r of chatRows) {
    const t = parseSteamLocal(r['Time Sent'], exportYear); if (!t) continue; const d = utcDate(t);
    if (!chat.has(d)) chat.set(d, { from: [], to: [], said: [] });
    const c = chat.get(d);
    const invite = /Invited you to play a game/i.test(r.Message);
    if (r.Sender === self) { if (invite) c.to.push(who(r.Recipient)); else c.said.push(`to ${who(r.Recipient)}: "${r.Message}"`); }
    else { if (invite) c.from.push(who(r.Sender)); else c.said.push(`${who(r.Sender)}: "${r.Message}"`); }
  }
  for (const [d, c] of chat) {
    const bits = [];
    if (c.from.length) bits.push(`game invites from ${list(counted(c.from))}`);
    if (c.to.length) bits.push(`invited ${list(counted(c.to))} to play`);
    bits.push(...c.said);
    add(d, `- **Steam chat**: ${bits.join('; ')} — *Source: ${SRC.account}*`);
  }

  // Discovery queue: games looked at
  const dq = new Map();
  for (const r of rows('DiscoveryQueueHistory', 'Discovery Queue Apps Viewed')) { const t = parseIsoUtc(r.Viewed); if (!t) continue; const d = utcDate(t); if (!dq.has(d)) dq.set(d, []); dq.get(d).push(r['Game or App']); }
  for (const [d, xs] of dq) add(d, `- **Steam discovery queue**: looked at ${xs.length} game${xs.length > 1 ? 's' : ''} (${list(xs, 6)}) — *Source: ${SRC.account}*`);

  // Interactive Recommender: what he wishlisted or ignored from it
  const ir = new Map();
  for (const r of rows('InteractiveRecommender')) { const t = parseSteamLocal(r['Time Clicked'], exportYear); if (!t) continue; const d = utcDate(t); if (!ir.has(d)) ir.set(d, new Map()); const m = ir.get(d); const act = String(r['Action Taken']).toLowerCase(); if (!m.has(act)) m.set(act, []); m.get(act).push(r.App); }
  const ACT = { wishlist: (xs) => `wishlisted ${list(xs, 15)}`, 'add to cart': (xs) => `added ${list(xs, 15)} to the cart`, ignore: (xs) => `ignored ${list(xs, 15)}` };
  for (const [d, m] of ir) add(d, `- **Steam Interactive Recommender**: ${[...m].map(([a, xs]) => (ACT[a] || ((ys) => `${a}: ${list(ys, 15)}`))(xs)).join('; ')} — *Source: ${SRC.account}*`);

  // Small dated tables
  for (const r of rows('GameReviewVotesAndTags')) { const t = parseIsoUtc(r['Time Voted']); if (t) add(utcDate(t), `- **Steam**: voted ${/yes/i.test(r['Vote Up']) ? 'up' : 'down'} a review of ${r['Game or App']} — *Source: ${SRC.account}*`); }
  for (const r of rows('SteamDeckCompatibility')) { const t = parseIsoUtc(r['Time Created']); if (t) add(utcDate(t), `- **Steam Deck**: compatibility feedback on ${r['Game or App']} ("${r.Feedback}") — *Source: ${SRC.account}*`); }
  for (const s of (pages.SteamHardwareRegistrations || { sections: [] }).sections) {
    const what = /Link/i.test(s.heading) ? 'a Steam Link' : /Controller/i.test(s.heading) && !/Personalization/i.test(s.heading) ? 'a Steam Controller' : null;
    if (!what) continue;
    for (const r of s.rows) { const t = parseIsoUtc(r[1]); if (t) add(utcDate(t), `- **Steam hardware**: registered ${what} — *Source: ${SRC.account}*`); }
  }
  for (const r of rows('MyForumMetadata', 'Forum Visits')) { const t = parseSteamLocal(r['Last Visit'], exportYear); if (t && !/^AppHub \d+$/.test(r['Forum Location'])) add(utcDate(t), `- **Steam forums**: last visit to ${r['Forum Location']} (${r['Forum Name']}) — *Source: ${SRC.account}*`); }
}

// ---- community: achievements, last played, review --------------------------
const communityFile = path.join(STEAM, 'steam-community.json');
if (fs.existsSync(communityFile)) {
  const c = JSON.parse(fs.readFileSync(communityFile, 'utf8'));
  const gameName = new Map((c.ownedGames || []).map(g => [String(g.appid), g.name]));
  const ach = new Map(); // date → Map(game → [names])
  for (const [appid, a] of Object.entries(c.achievements || {})) {
    for (const u of a.unlocked || []) {
      const t = parseSteamLocal(u.unlock, exportYear); if (!t) continue;
      const d = utcDate(t); if (!ach.has(d)) ach.set(d, new Map());
      const m = ach.get(d); const g = gameName.get(appid) || `app ${appid}`;
      if (!m.has(g)) m.set(g, []); m.get(g).push(u.name);
    }
  }
  for (const [d, m] of ach) add(d, `- **Steam achievements**: ${[...m].map(([g, xs]) => `${g} — ${list(xs, 6)}`).join('; ')} — *Source: ${SRC.community}*`);
  for (const g of c.ownedGames || []) {
    if (!g.rtime_last_played || !g.playtime_forever) continue;
    const h = g.playtime_forever / 60;
    add(utcDate(g.rtime_last_played * 1000), `- **Steam (last played)**: ${g.name} — ${h >= 1 ? Math.round(h) + ' h' : g.playtime_forever + ' min'} total — *Source: ${SRC.community}*`);
  }
  for (const r of c.reviews || []) {
    const d = parseDay(r.posted.replace(/^Posted\s+/, '').replace(/(\w+) (\d+), (\d{4})\.?/, (m, mo, dd, yy) => `${mo.slice(0, 3)} ${dd}, ${yy}`));
    const appid = (r.link.match(/app\/(\d+)/) || [])[1];
    add(d, `- **Steam review**: ${r.verdict.toLowerCase()} ${gameName.get(appid) || 'a game'} ("${r.text}"; ${r.hours}) — *Source: ${SRC.community}*`);
  }
}

// ---- Web API: friends since, account created (scripts/fetch-steam-api.js) ---
const apiFile = path.join(STEAM, 'steam-api.json');
if (fs.existsSync(apiFile)) {
  const a = JSON.parse(fs.readFileSync(apiFile, 'utf8'));
  const SRC_API = '_raw/steam/steam-api.json';
  if (a.account && a.account.timecreated) add(utcDate(a.account.timecreated * 1000), `- **Steam**: created his Steam account — *Source: ${SRC_API}*`);
  const since = new Map();
  for (const f of a.friends || []) {
    if (!f.friend_since) continue;
    const d = utcDate(f.friend_since * 1000);
    if (!since.has(d)) since.set(d, []);
    since.get(d).push(who(f.name || ''));
  }
  const NUM = ['', 'one', 'two', 'three', 'four', 'five'];
  for (const [d, names] of since) {
    const known = names.filter(n => n !== 'a Steam friend');
    const unknown = names.length - known.length;
    const parts = [...known];
    if (unknown) parts.push(known.length ? `${NUM[unknown] || unknown} unidentified Steam friend${unknown > 1 ? 's' : ''}` : `${unknown > 1 ? (NUM[unknown] || unknown) + ' Steam friends' : 'a Steam friend'} not yet identified`);
    add(d, `- **Steam**: became friends with ${list(parts)} — *Source: ${SRC_API}*`);
  }
}

// ---- write ------------------------------------------------------------------
function appendLines(filePath, dateStr, newLines) {
  newLines = newLines.map(maskPII);
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const toAdd = newLines.filter(l => !existing.includes(l));
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}
if (process.argv.includes('--dry')) {
  const want = process.argv.find(a => /^\d{4}-\d{2}/.test(a));
  for (const [d, lines] of [...byDate].sort()) if (!want || d.startsWith(want)) for (const l of lines) console.log(d, l.replace(/ — \*Source:.*$/, ''));
  console.log(`(dry run) ${[...byDate.values()].flat().length} lines across ${byDate.size} dates; unmatched Steam names: ${unmatched.size}`);
  process.exit(0);
}
let created = 0, updated = 0, skipped = 0, total = 0;
for (const [d, lines] of [...byDate].sort()) {
  total += lines.length;
  const r = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
  if (r === 'created') created++; else if (r === 'updated') updated++; else skipped++;
}
console.log(`Lines: ${total} across ${byDate.size} dates (purchases ${counts.purchases || 0}, refunds ${counts.refunds || 0})`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
if (unmatched.size) console.log(`Steam names not in meta/aliases.json: ${unmatched.size} (written as "a Steam friend")`);
