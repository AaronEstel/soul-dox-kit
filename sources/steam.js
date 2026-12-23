// Steam. There's no single export, so the files come from the owner's own logged-in browser and the Web API:
//   _raw/steam/steam-purchase-history.tsv  store.steampowered.com/account/history
//   _raw/steam/steam-accountdata.json      help.steampowered.com/en/accountdata (all its sub-pages)
//   _raw/steam/steam-community.json        steamcommunity.com: owned games and playtime, achievements, reviews
//   _raw/steam/steam-api.json              scripts/fetch-steam-api.js: friends since, account created
//   _raw/steam/playtime.jsonl              the same script, run daily: how much each game's total playtime grew
//   _raw/steam/achievements-api.jsonl      and the achievements unlocked in the games played, with their times
// One record per purchase, install, sign-in, achievement and so on; lines() rolls each kind up per day
// ("Steam achievements: Game — a, b and c"). Steam names resolve through meta/aliases.json (platform "Steam");
// unknown ones are written "a Steam friend", so no handle reaches the archive.

const fs = require('fs');
const path = require('path');
const { clock12 } = require('../scripts/lib/local-time');

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const EXPORT_YEAR = 2026;   // Steam's account pages leave the current year off ("Jan 4 @ 7:48pm")
const KINDS = ['purchase', 'install', 'remoteplay', 'signin', 'chat', 'discovery', 'recommender', 'reviewvote', 'deck', 'hardware', 'forum', 'achievement', 'lastplayed', 'played', 'review', 'account', 'friend'];

function clockFor(tz) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const parts = (ms) => { const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return { y: +p.year, m: +p.month - 1, d: +p.day, h: +p.hour, min: +p.minute }; };
  const toUtc = (y, m, d, h, min) => { const want = Date.UTC(y, m, d, h, min); let g = want; for (let i = 0; i < 3; i++) { const p = parts(g); g += want - Date.UTC(p.y, p.m, p.d, p.h, p.min); } return g; };
  const clock = (ms) => { const p = parts(ms); return `${((p.h + 11) % 12) + 1}:${String(p.min).padStart(2, '0')} ${p.h < 12 ? 'AM' : 'PM'}`; };
  // "Oct 13, 2026 @ 10:21pm EDT" or "Jan 4 @ 7:48pm" (local) -> UTC ms
  const local = (s) => {
    const m = String(s).match(/([A-Z][a-z]{2})\s+(\d{1,2})(?:,\s*(\d{4}))?\s*@\s*(\d{1,2}):(\d{2})\s*([ap]m)/i);
    if (!m) return null;
    let h = +m[4] % 12; if (/pm/i.test(m[6])) h += 12;
    return toUtc(m[3] ? +m[3] : EXPORT_YEAR, MONTHS[m[1]], +m[2], h, +m[5]);
  };
  return { clock, local };
}
// "2026-10-13 01:26:25.163" (UTC) -> ms
const isoUtc = (s) => { const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null; };
// "Oct 8, 2026" -> "2026-10-08"
const dayOfText = (s) => { const m = String(s).match(/([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{4})/); return m ? `${m[3]}-${String(MONTHS[m[1]] + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };

const list = (arr, max = 8) => {
  const u = [...new Set(arr)];
  const shown = u.slice(0, max), more = u.length - shown.length;
  const joined = shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] || '';
  return more > 0 ? `${shown.join(', ')} and ${more} more` : joined;
};
const counted = (arr) => { const c = new Map(); for (const x of arr) c.set(x, (c.get(x) || 0) + 1); return [...c].map(([k, n]) => (n > 1 ? `${k} (${n})` : k)); };
const groupBy = (xs, key) => { const m = new Map(); for (const x of xs) { const k = key(x); (m.get(k) || m.set(k, []).get(k)).push(x); } return m; };

module.exports = {
  id: 'steam',
  name: 'Steam',
  describe: 'saved from your logged-in browser and the Web API into _raw/steam/ (see docs/sources.md)',
  folder: 'steam',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'steam')),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text

  *read(ctx) {
    const dir = path.join(ctx.RAW, 'steam');
    // the export writes times in the zone it was made in; lines show them on the owner's clock where they lived then
    const { local } = clockFor(ctx.config.timezone), clock = clock12;
    const short = ctx.config.steam.shortNames || {};
    const who = (name) => { const slug = ctx.aliases.slug('Steam', name); return slug ? short[slug] || ctx.aliases.name('Steam', name) : 'a Steam friend'; };
    let n = 0;
    const rec = (kind, when, data, file) => ({ id: `${kind}:${n++}`, kind, ...(typeof when === 'string' ? { day: when } : { time: when }), data, ref: { file: ctx.rel(path.join(dir, file)) } });

    // purchases
    const tsv = path.join(dir, 'steam-purchase-history.tsv');
    if (fs.existsSync(tsv)) {
      const rows = fs.readFileSync(tsv, 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
      const head = rows.shift().split('\t');
      const col = (r, name) => r[head.indexOf(name)] || '';
      for (const line of rows) {
        const r = line.split('\t');
        const day = dayOfText(col(r, 'Date'));
        const type = col(r, 'Type'), total = col(r, 'Total').replace(/\s*\|\s*Credit/, '');
        const parts = col(r, 'Items').split(' | ').map((s) => s.trim()).filter(Boolean);
        if (!day || /Market Transaction/.test(type) || /Wallet Credit/.test(parts.join(' '))) continue;
        const mine = [], gifts = [];
        for (let i = 0; i < parts.length; i++) {
          const g = (parts[i + 1] || '').match(/^Gift sent to (.+)$/);
          if (parts[i] === 'Refund' || /^Gift sent to /.test(parts[i])) continue;
          if (g) { gifts.push({ item: parts[i], to: who(g[1]) }); i++; } else mine.push(parts[i]);
        }
        yield rec('purchase', day, { type, total, mine: mine.filter((x, i) => x !== mine[i - 1]), gifts }, 'steam-purchase-history.tsv');
      }
    }

    // the account-data pages
    const acct = path.join(dir, 'steam-accountdata.json');
    if (fs.existsSync(acct)) {
      const pages = JSON.parse(fs.readFileSync(acct, 'utf8')).pages;
      const F = 'steam-accountdata.json';
      const rows = (page, heading) => {
        const p = pages[page]; if (!p) return [];
        return (heading ? p.sections.filter((s) => s.heading === heading) : p.sections).flatMap((s) => s.rows.map((r) => Object.fromEntries(s.head.map((h, i) => [h, r[i]]))));
      };
      for (const r of rows('InstallHistory')) { const t = isoUtc(r['Time Installed']); if (t) yield rec('install', t, { app: r['Game or App'], at: clock(t) }, F); }
      for (const r of rows('RemotePlaySessions')) {
        const a = local(r['Session Started']), b = local(r['Session Ended']);
        if (a) yield rec('remoteplay', a, { app: r['Game or App'], from: clock(a), to: b ? clock(b) : null, device: r['Device Type'] || '' }, F);
      }
      for (const r of rows('SteamLoginHistory')) { const t = local(r['Login Time']); if (t) yield rec('signin', t, { at: clock(t) }, F); }
      const chat = rows('GetFriendMessagesLog');
      const freq = new Map();
      for (const r of chat) for (const x of [r.Sender, r.Recipient]) freq.set(x, (freq.get(x) || 0) + 1);
      const self = [...freq].sort((a, b) => b[1] - a[1])[0]?.[0];
      for (const r of chat) {
        const t = local(r['Time Sent']);
        if (!t) continue;
        const mine = r.Sender === self;
        yield rec('chat', t, { mine, other: who(mine ? r.Recipient : r.Sender), invite: /Invited you to play a game/i.test(r.Message), message: r.Message }, F);
      }
      for (const r of rows('DiscoveryQueueHistory', 'Discovery Queue Apps Viewed')) { const t = isoUtc(r.Viewed); if (t) yield rec('discovery', t, { app: r['Game or App'] }, F); }
      for (const r of rows('InteractiveRecommender')) { const t = local(r['Time Clicked']); if (t) yield rec('recommender', t, { action: String(r['Action Taken']).toLowerCase(), app: r.App }, F); }
      for (const r of rows('GameReviewVotesAndTags')) { const t = isoUtc(r['Time Voted']); if (t) yield rec('reviewvote', t, { up: /yes/i.test(r['Vote Up']), app: r['Game or App'] }, F); }
      for (const r of rows('SteamDeckCompatibility')) { const t = isoUtc(r['Time Created']); if (t) yield rec('deck', t, { app: r['Game or App'], feedback: r.Feedback }, F); }
      for (const s of (pages.SteamHardwareRegistrations || { sections: [] }).sections) {
        const what = /Link/i.test(s.heading) ? 'a Steam Link' : /Controller/i.test(s.heading) && !/Personalization/i.test(s.heading) ? 'a Steam Controller' : null;
        if (what) for (const r of s.rows) { const t = isoUtc(r[1]); if (t) yield rec('hardware', t, { what }, F); }
      }
      for (const r of rows('MyForumMetadata', 'Forum Visits')) { const t = local(r['Last Visit']); if (t && !/^AppHub \d+$/.test(r['Forum Location'])) yield rec('forum', t, { location: r['Forum Location'], forum: r['Forum Name'] }, F); }
    }

    const had = new Set();   // achievements the community pages gave, which the API may give again
    // community pages: achievements, last played, reviews
    const comm = path.join(dir, 'steam-community.json');
    if (fs.existsSync(comm)) {
      const c = JSON.parse(fs.readFileSync(comm, 'utf8'));
      const F = 'steam-community.json';
      const game = new Map((c.ownedGames || []).map((g) => [String(g.appid), g.name]));
      for (const [appid, a] of Object.entries(c.achievements || {})) {
        for (const u of a.unlocked || []) { const t = local(u.unlock); if (t) { had.add(`${appid}|${u.name}`); yield rec('achievement', t, { game: game.get(appid) || `app ${appid}`, name: u.name }, F); } }
      }
      for (const g of c.ownedGames || []) if (g.rtime_last_played && g.playtime_forever) yield rec('lastplayed', g.rtime_last_played * 1000, { game: g.name, minutes: g.playtime_forever }, F);
      for (const r of c.reviews || []) {
        const day = dayOfText(r.posted.replace(/^Posted\s+/, '').replace(/(\w+) (\d+), (\d{4})\.?/, (m, mo, dd, yy) => `${mo.slice(0, 3)} ${dd}, ${yy}`));
        const appid = (r.link.match(/app\/(\d+)/) || [])[1];
        if (day) yield rec('review', day, { verdict: r.verdict.toLowerCase(), game: game.get(appid) || 'a game', text: r.text, hours: r.hours }, F);
      }
    }

    // the Web API's daily totals: what each game was played between one run and the next. The play is put on the
    // day the game was last played when that falls between the two, else on the day before the later run.
    const jsonl = (name) => { const p = path.join(dir, name); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
    for (const p of jsonl('playtime.jsonl')) {
      const a = Date.parse(p.since), b = Date.parse(p.at), last = (p.last_played || 0) * 1000;
      const days = Math.round((b - a) / 864e5);
      yield rec('played', last > a && last <= b ? last : b - 12 * 3600e3, { game: p.name, minutes: p.minutes, total: p.total, span: days > 1 ? [p.since.slice(0, 10), p.at.slice(0, 10)] : null }, 'playtime.jsonl');
    }
    for (const u of jsonl('achievements-api.jsonl')) {
      if (had.has(`${u.appid}|${u.name}`)) continue;
      had.add(`${u.appid}|${u.name}`);
      yield rec('achievement', u.unlocktime * 1000, { game: u.game, name: u.name }, 'achievements-api.jsonl');
    }

    // the Web API
    const api = path.join(dir, 'steam-api.json');
    if (fs.existsSync(api)) {
      const a = JSON.parse(fs.readFileSync(api, 'utf8'));
      if (a.account && a.account.timecreated) yield rec('account', a.account.timecreated * 1000, {}, 'steam-api.json');
      for (const f of a.friends || []) if (f.friend_since) yield rec('friend', f.friend_since * 1000, { name: who(f.name || '') }, 'steam-api.json');
    }
  },

  lines(records) {
    const out = [];
    const byKind = groupBy(records, (r) => r.kind);
    const of = (k) => byKind.get(k) || [];
    const at = (rs) => [...rs].sort((a, b) => a.time - b.time);
    const ref = (rs) => rs[0].ref;
    for (const r of of('purchase')) {
      const { type, total, mine, gifts } = r.data;
      if (/^Refund/.test(type)) { out.push({ label: 'Steam refund', text: `${list(mine.length ? mine : gifts.map((g) => g.item))} — ${total}`, ref: r.ref }); continue; }
      if (/In-Game/.test(type)) { out.push({ label: 'Steam in-game purchase', text: `${mine.join(' — ')} — ${total}`, ref: r.ref }); continue; }
      const byItem = groupBy(gifts, (g) => g.item), byPerson = groupBy(gifts, (g) => g.to);
      // "Game A to <friend 1>, <friend 2> and <friend 3>" when one item went to several people; else "A and B to <friend>"
      const giftText = byItem.size === 1 ? `${[...byItem.keys()][0]} to ${list(counted([...byItem.values()][0].map((g) => g.to)))}`
        : [...byPerson].map(([p, gs]) => `${list(gs.map((g) => g.item), 12)} to ${p}`).join('; ');
      if (gifts.length && !mine.length) out.push({ label: 'Steam gift', text: `${giftText} — ${total}`, ref: r.ref });
      else if (gifts.length) out.push({ label: 'Steam purchase', text: `${list(mine, 20)}; gifted ${giftText} — ${total}`, ref: r.ref });
      else out.push({ label: 'Steam purchase', text: `${list(mine, 20)} — ${total}`, ref: r.ref });
    }
    if (of('install').length) out.push({ label: 'Steam installs', text: list(at(of('install')).map((r) => `${r.data.app} (${r.data.at})`), 12), ref: ref(of('install')) });
    if (of('remoteplay').length) out.push({ label: 'Steam Remote Play', text: at(of('remoteplay')).map((r) => `${r.data.app}, ${r.data.from}${r.data.to ? `–${r.data.to}` : ''}${r.data.device ? ` (${r.data.device.toLowerCase()})` : ''}`).join('; '), ref: ref(of('remoteplay')) });
    if (of('signin').length) out.push({ label: 'Steam sign-ins', text: `${of('signin').length} (first ${at(of('signin'))[0].data.at})`, ref: ref(of('signin')) });
    if (of('chat').length) {
      const rs = of('chat'), bits = [];
      const from = rs.filter((r) => !r.data.mine && r.data.invite).map((r) => r.data.other), to = rs.filter((r) => r.data.mine && r.data.invite).map((r) => r.data.other);
      if (from.length) bits.push(`game invites from ${list(counted(from))}`);
      if (to.length) bits.push(`invited ${list(counted(to))} to play`);
      for (const r of rs) if (!r.data.invite) bits.push(r.data.mine ? `to ${r.data.other}: "${r.data.message}"` : `${r.data.other}: "${r.data.message}"`);
      out.push({ label: 'Steam chat', text: bits.join('; '), ref: ref(rs) });
    }
    if (of('discovery').length) { const xs = of('discovery').map((r) => r.data.app); out.push({ label: 'Steam discovery queue', text: `looked at ${xs.length} game${xs.length > 1 ? 's' : ''} (${list(xs, 6)})`, ref: ref(of('discovery')) }); }
    if (of('recommender').length) {
      const ACT = { wishlist: (xs) => `wishlisted ${list(xs, 15)}`, 'add to cart': (xs) => `added ${list(xs, 15)} to the cart`, ignore: (xs) => `ignored ${list(xs, 15)}` };
      const byAct = groupBy(of('recommender'), (r) => r.data.action);
      out.push({ label: 'Steam Interactive Recommender', text: [...byAct].map(([a, rs]) => (ACT[a] || ((ys) => `${a}: ${list(ys, 15)}`))(rs.map((r) => r.data.app))).join('; '), ref: ref(of('recommender')) });
    }
    for (const r of of('reviewvote')) out.push({ label: 'Steam', text: `voted ${r.data.up ? 'up' : 'down'} a review of ${r.data.app}`, ref: r.ref });
    for (const r of of('deck')) out.push({ label: 'Steam Deck', text: `compatibility feedback on ${r.data.app} ("${r.data.feedback}")`, ref: r.ref });
    for (const r of of('hardware')) out.push({ label: 'Steam hardware', text: `registered ${r.data.what}`, ref: r.ref });
    for (const r of of('forum')) out.push({ label: 'Steam forums', text: `last visit to ${r.data.location} (${r.data.forum})`, ref: r.ref });
    if (of('achievement').length) out.push({ label: 'Steam achievements', text: [...groupBy(of('achievement'), (r) => r.data.game)].map(([g, rs]) => `${g} — ${list(rs.map((r) => r.data.name), 6)}`).join('; '), ref: ref(of('achievement')) });
    if (of('played').length) {
      const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`);
      // totals taken some days apart can't say which of the days the play was on
      out.push({ label: 'Steam play', text: [...of('played')].sort((a, b) => b.data.minutes - a.data.minutes).map((r) => `${r.data.game} — ${hm(r.data.minutes)}${r.data.span ? ` between ${r.data.span[0]} and ${r.data.span[1]}, last played this day` : ''} (${hm(r.data.total - r.data.total % (r.data.total >= 60 ? 60 : 1))} in all)`).join('; '), ref: ref(of('played')) });
    }
    for (const r of of('lastplayed')) { const h = r.data.minutes / 60; out.push({ label: 'Steam (last played)', text: `${r.data.game} — ${h >= 1 ? `${Math.round(h)} h` : `${r.data.minutes} min`} total`, ref: r.ref }); }
    for (const r of of('review')) out.push({ label: 'Steam review', text: `${r.data.verdict} ${r.data.game} ("${r.data.text}"; ${r.data.hours})`, ref: r.ref });
    for (const r of of('account')) out.push({ label: 'Steam', text: 'created his Steam account', ref: r.ref });
    if (of('friend').length) {
      const NUM = ['', 'one', 'two', 'three', 'four', 'five'];
      const names = of('friend').map((r) => r.data.name), known = names.filter((x) => x !== 'a Steam friend'), unknown = names.length - known.length;
      const parts = [...known];
      if (unknown) parts.push(known.length ? `${NUM[unknown] || unknown} unidentified Steam friend${unknown > 1 ? 's' : ''}` : `${unknown > 1 ? `${NUM[unknown] || unknown} Steam friends` : 'a Steam friend'} not yet identified`);
      out.push({ label: 'Steam', text: `became friends with ${list(parts)}`, ref: ref(of('friend')) });
    }
    return out;
  },
};
