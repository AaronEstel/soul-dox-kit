// The Meta Quest (Oculus) account export (Accounts Center → Download your information), unzipped into
// _raw/meta/extracted/. One "**Meta Quest**" line a day: the headset's setup, store purchases and free claims, the
// levels and apps last used that day, and achievement counts.
//
// What the files mean: your_orders.json has every store order (orders with no app name are Beat Saber music packs:
// per-song lines plus the pack price, so the highest price is what was paid). worlds_visited.json lists
// "destinations" (Beat Saber levels, Pistol Whip scenes…) with the last time each was visited, so a day's list is
// what was played that day for the last time, not everything played. apps.json gives each app's last use;
// achievements.json only unlock times, no names. IP addresses, coordinates, the serial and the username are left out.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'meta', 'extracted');
// store app ids in the destination links (public catalogue ids)
const APP_IDS = { 2448060205267927: 'Beat Saber', 2104963472963790: 'Pistol Whip', 2299465166734471: 'Epic Roller Coasters', 2215004568539258: 'Echo VR', 2035353573194060: 'Half + Half', 1995434190525828: 'Beat Saber' };
// built-in apps, home environments and demos aren't worth a "last opened"
const QUIET = /^(Oculus (Rooms|Video|Gallery|Social)|Browser|Feed|TV|Meta AI|Store|Horizon Home|Classic Home|First Steps|Guides and Setup|Theater Elsewhere|Studio|Bubbles|Quest Dome|Cyber City|Desert Terrace|Ryokan Retreat|Winter Lodge|Mountain Study|Crystal Atrium|Paradiso|Cascadia|Polar Village|Abstraction|Futurescape|Space Station)$|Demo$/;
const fix = (s) => (typeof s === 'string' ? Buffer.from(s, 'latin1').toString('utf8') : s);
const lv = (e, label) => { const x = (e.label_values || []).find((v) => v.label === label); return x ? x.value ?? x.href ?? x.timestamp_value : undefined; };
function pairs(x, out = []) {
  if (Array.isArray(x)) x.forEach((y) => pairs(y, out));
  else if (x && typeof x === 'object') {
    if (x.label !== undefined && (x.value !== undefined || x.timestamp_value !== undefined)) out.push([x.label, x.value ?? x.timestamp_value]);
    for (const v of Object.values(x)) if (v && typeof v === 'object') pairs(v, out);
  }
  return out;
}
const list = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0]);
// "Song - Hard" + "Song - Expert" -> "Song (Hard/Expert)"
function levelList(names) {
  const by = new Map();
  for (const n of names) {
    const m = n.match(/^(.*?)(?: - | )(Easy|Normal|Hard|Expert\+?)$/);
    const [song, diff] = m ? [m[1], m[2]] : [n, null];
    if (!by.has(song)) by.set(song, []);
    if (diff) by.get(song).push(diff);
  }
  return [...by].map(([song, diffs]) => (diffs.length ? `${song} (${diffs.join('/')})` : song)).join(', ');
}

module.exports = {
  id: 'meta-quest',
  name: 'Meta Quest',
  describe: 'Accounts Center → Download your information (Meta Quest); unzip into _raw/meta/extracted/',
  folder: 'meta/extracted',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'label',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const read = (f) => (fs.existsSync(path.join(dir(ctx), f)) ? JSON.parse(fs.readFileSync(path.join(dir(ctx), f), 'utf8')) : []);
    const ref = { file: `${ctx.rel(dir(ctx))}/` };
    const setup = lv(read('device_information/vr_device_sync_data.json'), 'Device setup time');
    if (setup) yield { id: 'setup', kind: 'setup', time: setup * 1000, ref };
    for (const [i, o] of read('your_apps_and_content/your_orders.json').entries()) {
      if (lv(o, 'Order status') !== 'Purchased') continue;
      const p = pairs(o);
      const apps = [...new Set(p.filter(([k]) => k === 'App name').map(([, v]) => fix(v)))];
      const prices = p.filter(([k]) => k === 'Price').map(([, v]) => parseFloat(String(v).replace(/[^\d.]/g, ''))).filter((n) => !isNaN(n));
      yield { id: `order:${i}`, kind: 'order', time: o.timestamp * 1000, data: { apps, paid: prices.length ? Math.max(...prices) : 0 }, ref };
    }
    for (const [i, w] of read('worlds/worlds_visited.json').entries()) {
      const name = fix(lv(w, 'Name'));
      if (!name || /^(Main Menu|Lobby|Social Lobby|Tutorials)$/.test(name)) continue;
      const id = (String(lv(w, 'URL') || '').match(/\/vr\/(\d+)/) || [])[1];
      yield { id: `world:${i}`, kind: 'level', time: w.timestamp * 1000, text: name, data: { app: APP_IDS[id] || 'another app' }, ref };
    }
    for (const [i, a] of read('your_apps_and_content/apps.json').entries()) {
      const used = lv(a, 'Last used'), name = fix(a.title || lv(a, 'Item name'));
      if (used && !QUIET.test(name)) yield { id: `app:${i}`, kind: 'opened', time: used * 1000, text: name, ref };
    }
    for (const [i, a] of read('your_apps_and_content/achievements.json').entries()) {
      const t = lv(a, 'Unlock time');
      if (t) yield { id: `ach:${i}`, kind: 'achievement', time: t * 1000, ref };
    }
  },

  lines(records) {
    const of = (k) => records.filter((r) => r.kind === k);
    const bought = [], free = [], levels = {};
    for (const o of of('order')) {
      const { apps, paid } = o.data;
      if (!apps.length) bought.push(`a Beat Saber music pack ($${paid.toFixed(2)})`);
      else if (!paid) free.push(...apps);
      else bought.push(apps.length > 1 ? `a bundle of ${list(apps)} ($${paid.toFixed(2)})` : `${apps[0]} ($${paid.toFixed(2)})`);
    }
    for (const l of of('level')) (levels[l.data.app] ||= []).push(l.text);
    const parts = [];
    if (of('setup').length) parts.push('set up the Oculus Quest');
    if (bought.length) parts.push(`bought ${list(bought)}`);
    if (free.length) parts.push(`claimed free ${list(free)}`);
    for (const [app, names] of Object.entries(levels)) parts.push(`${app}, last played: ${levelList(names)}`);
    const opened = of('opened').map((r) => r.text).filter((n) => !levels[n]);
    if (opened.length) parts.push(`last opened ${list(opened)}`);
    const ach = of('achievement').length;
    if (ach) parts.push(`${ach} achievement${ach > 1 ? 's' : ''} unlocked`);
    return parts.length ? [{ label: 'Meta Quest', text: parts.join('; '), ref: records[0].ref }] : [];
  },
};
