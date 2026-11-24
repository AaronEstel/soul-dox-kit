// Nintendo's answer to a personal-data request (nintendo.com/privacy-request; a zip that arrives some weeks later),
// unzipped into _raw/nintendo/extracted/. Inside, <request id>/<request id>_<console>/ holds one folder per service,
// the same account data repeated for each console on the account, so each service is read once:
//   10_1_Nintendo eShop Purchases   every eShop transaction: games and add-ons bought, claimed or redeemed
//   71_Play Activity                each game's first and latest play, total time and times played (no sessions)
//   1_Nintendo Account/My Nintendo  the account's creation, Switch friends, consoles signed in to
//   30_… Membership Management      Nintendo Switch Online memberships
//   40_Animal Crossing_ New Horizons  the island's name and the day it was registered
// Timeline:
//   **Nintendo eShop**: bought Hades ($24.99); claimed Fallout Shelter
//   **Nintendo Switch**: first played Hades; last played Celeste (11 h, played 9 times)
//   **Nintendo**: account created · became Switch friends with Sam · signed in on another Switch
//   **Nintendo Switch Online**: family membership, 12 months
// Serial numbers, card details, addresses and sign-in records are not copied. A friend's Switch nickname resolves
// through meta/aliases.json (platform Nintendo). Left unread: funds added, My Nintendo points and missions, the
// wishlist (product ids only), eShop browsing events, Zelda Notes totals and error reports.

const fs = require('fs');
const path = require('path');

const root = (ctx) => path.join(ctx.RAW, 'nintendo', 'extracted');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
// the first file under any console's folder for a service (its folder starts with `prefix`) that `pick` accepts
function service(ctx, prefix, pick = (f) => /\.json$/.test(f)) {
  if (!fs.existsSync(root(ctx))) return null;
  for (const req of fs.readdirSync(root(ctx)).sort()) {
    const r = path.join(root(ctx), req);
    if (!fs.statSync(r).isDirectory()) continue;
    for (const con of fs.readdirSync(r).sort()) {
      const c = path.join(r, con);
      if (!fs.statSync(c).isDirectory()) continue;
      const dir = fs.readdirSync(c).find((d) => d.startsWith(prefix));
      if (!dir) continue;
      const walk = (d) => fs.readdirSync(d).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).flatMap((f) => (fs.statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));
      const hit = walk(path.join(c, dir)).find((f) => pick(path.basename(f)) && fs.statSync(f).size > 2);
      if (hit) return hit;
    }
  }
  return null;
}
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');
const hours = (s) => (s >= 3600 ? `${Math.round(s / 3600)} h` : `${Math.max(1, Math.round(s / 60))} min`);
const money = (n, cur) => (cur === 'USD' || !cur ? `$${(+n).toFixed(2)}` : `${(+n).toFixed(2)} ${cur}`);
const name = (s) => (s || '').replace(/[™®]/g, '').replace(/\s+/g, ' ').trim();

module.exports = {
  id: 'nintendo',
  name: 'Nintendo',
  describe: 'nintendo.com/privacy-request → request your data (the zip comes some weeks later); unzip into _raw/nintendo/extracted/',
  folder: 'nintendo/extracted',
  detect: (ctx) => !!(service(ctx, '71_Play Activity') || service(ctx, '10_1_')),
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const rel = (f) => ({ file: ctx.rel(f) });

    const shop = service(ctx, '10_1_');
    for (const p of (shop && readJson(shop)) || []) {
      const time = Date.parse(`${p.transactionDate}Z`);
      if (!time || !/^(PURCHGAME|REDEEMGAME)$/.test(p.transactionType) || !p.contentName) continue;   // not funds added or moved
      yield { id: `shop:${p.transactionId}`, kind: 'purchase', time, text: name(p.contentName), data: { paid: +p.totalPaid || 0, currency: p.currency, redeemed: p.transactionType === 'REDEEMGAME' }, ref: rel(shop) };
    }

    const play = service(ctx, '71_Play Activity');
    for (const g of ((play && readJson(play)) || {}).play_statistics || []) {
      const game = name(g.application_name), totals = { seconds: g.total_play_time || 0, count: g.total_play_count || 0 };
      if (!game) continue;
      const first = g.first_play_time > 86400 ? g.first_play_time * 1000 : null, last = g.latest_play_time > 86400 ? g.latest_play_time * 1000 : null;
      if (first) yield { id: `first:${game}`, kind: 'play', time: first, text: game, data: { what: 'first', ...totals, last }, ref: rel(play) };
      if (last) yield { id: `last:${game}`, kind: 'play', time: last, text: game, data: { what: 'last', ...totals, first }, ref: rel(play) };
    }

    const acct = service(ctx, '1_Nintendo Account');
    const a = (acct && readJson(acct)) || {};
    if (a.naUser?.createdAt) yield { id: 'account', kind: 'account', time: a.naUser.createdAt * 1000, text: '', data: { what: 'account created' }, ref: rel(acct) };
    for (const f of a.nxFriends || []) {
      if (!f.createdAt || !f.friendNickname) continue;
      const who = ctx.aliases.name('Nintendo', f.friendNickname) || f.friendNickname;
      yield { id: `friend:${f.friendNickname}:${f.createdAt}`, kind: 'friend', time: f.createdAt * 1000, people: [who], text: '', data: { what: `became Switch friends with ${who}` }, ref: rel(acct) };
    }
    const consoles = (a.nxDeviceHistories || []).filter((d) => d.createdAt).sort((x, y) => x.createdAt - y.createdAt);
    for (const [i, d] of consoles.entries()) {
      yield { id: `console:${d.createdAt}`, kind: 'console', time: d.createdAt * 1000, text: '', data: { what: i ? 'signed in on another Switch' : 'signed in on a Switch for the first time' }, ref: rel(acct) };
    }

    const nso = service(ctx, '30_');
    for (const t of ((nso && readJson(nso)) || {}).right_transactions || []) {
      const time = Date.parse(t.created_at);
      if (!time || t.type !== 'add_time' || !t.time) continue;
      const months = Math.round(t.time / (30.4 * 86400)), days = Math.round(t.time / 86400);
      yield { id: `nso:${t.created_at}:${t.plan_type}`, kind: 'membership', time, text: '', data: { what: `${t.plan_type} membership${t.trial ? ' (trial)' : ''}, ${months >= 1 ? `${months} month${months === 1 ? '' : 's'}` : `${days} day${days === 1 ? '' : 's'}`}` }, ref: rel(nso) };
    }

    const island = service(ctx, '40_Animal Crossing', (f) => /-3\.txt$/.test(f));
    for (const i of (island && readJson(island)) || []) {
      const time = Date.parse(i.created_at);
      if (time && i.name) yield { id: `acnh:island:${i.name}`, kind: 'island', time, text: '', data: { what: `Animal Crossing: New Horizons island "${i.name}" registered` }, ref: rel(island) };
    }
  },

  lines(records) {
    const out = [];
    const of = (...kinds) => records.filter((r) => kinds.includes(r.kind)).sort((a, b) => a.time - b.time);
    const bought = of('purchase');
    if (bought.length) {
      const paid = bought.filter((r) => r.data.paid > 0 && !r.data.redeemed), code = bought.filter((r) => r.data.redeemed), free = bought.filter((r) => !r.data.paid && !r.data.redeemed);
      const parts = [
        ...(paid.length ? [`bought ${list(paid.map((r) => `${r.text} (${money(r.data.paid, r.data.currency)})`))}`] : []),
        ...(code.length ? [`redeemed a code for ${list(code.map((r) => r.text))}`] : []),
        ...(free.length ? [`claimed ${list(free.map((r) => r.text))}`] : []),
      ];
      out.push({ label: 'Nintendo eShop', text: parts.join('; '), ref: { file: bought[0].ref.file } });
    }
    const plays = of('play');
    if (plays.length) {
      const total = (r) => (r.data.seconds ? ` (${hours(r.data.seconds)}${r.data.count > 1 ? `, played ${r.data.count} times` : ''})` : '');
      const sameDay = (r) => plays.some((o) => o !== r && o.text === r.text);   // first and last on one day: played only then
      const only = plays.filter((r) => r.data.what === 'last' && sameDay(r));
      const first = plays.filter((r) => r.data.what === 'first' && !sameDay(r)), last = plays.filter((r) => r.data.what === 'last' && !sameDay(r));
      const parts = [
        ...(first.length ? [`first played ${list(first.map((r) => r.text))}`] : []),
        ...(only.length ? [`played ${list(only.map((r) => `${r.text}${r.data.seconds ? ` (${hours(r.data.seconds)})` : ''}`))}, this day only`] : []),
        ...(last.length ? [`last played ${list(last.map((r) => `${r.text}${total(r)}`))}`] : []),
      ];
      out.push({ label: 'Nintendo Switch', text: parts.join('; '), ref: { file: plays[0].ref.file } });
    }
    const other = of('account', 'friend', 'console', 'island');
    if (other.length) out.push({ label: 'Nintendo', text: other.map((r) => r.data.what).join(' · '), ref: { file: other[0].ref.file } });
    const nso = of('membership');
    if (nso.length) out.push({ label: 'Nintendo Switch Online', text: nso.map((r) => r.data.what).join('; '), ref: { file: nso[0].ref.file } });
    return out;
  },
};
