#!/usr/bin/env node
// Add the Meta Quest (Oculus) account export to the daily timeline: one "**Meta Quest**" line per day with the
// headset setup, store purchases and free claims, the levels and apps last used that day, and achievement counts.
// The export (Accounts Center → Download your information) is unzipped to _raw/meta/extracted/.
//
// What the files mean: your_orders.json has every store order (apps by name; orders with no app name are Beat
// Saber music packs: per-song lines plus the pack price, so the highest price is what was paid). worlds_visited.json
// lists "destinations" (Beat Saber levels, Pistol Whip scenes...) with the last time each was visited, so a day's
// list is what was played that day for the last time, not everything played. apps.json gives each app's last use;
// achievements.json only unlock times, no names. IP addresses, coordinates, the headset serial and the username
// are left out. Meta writes UTF-8 text as Latin-1 escapes, undone by fix(). Days are UTC, like the other parsers.
//
// Usage: node scripts/parse-meta-quest.js [--dry]

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const dry = process.argv.includes('--dry');
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const DIR = path.join(findRaw(), 'meta', 'extracted');
const SOURCE = '_raw/meta/extracted/';
const DAILY = path.join(DATA, 'timeline/daily');

// Store app IDs in the destination links (public catalogue IDs)
const APP_IDS = {
  2448060205267927: 'Beat Saber', 2104963472963790: 'Pistol Whip', 2299465166734471: 'Epic Roller Coasters',
  2215004568539258: 'Echo VR', 2035353573194060: 'Half + Half', 1995434190525828: 'Beat Saber',
};
// Built-in apps, home environments and demos aren't worth a "last opened" mention
const QUIET = /^(Oculus (Rooms|Video|Gallery|Social)|Browser|Feed|TV|Meta AI|Store|Horizon Home|Classic Home|First Steps|Guides and Setup|Theater Elsewhere|Studio|Bubbles|Quest Dome|Cyber City|Desert Terrace|Ryokan Retreat|Winter Lodge|Mountain Study|Crystal Atrium|Paradiso|Cascadia|Polar Village|Abstraction|Futurescape|Space Station)$|Demo$/;

const fix = s => (typeof s === 'string' ? Buffer.from(s, 'latin1').toString('utf8') : s);
const read = f => (fs.existsSync(path.join(DIR, f)) ? JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) : []);
const day = sec => new Date(sec * 1000).toISOString().slice(0, 10);
const lv = (e, label) => { const x = (e.label_values || []).find(v => v.label === label); return x ? (x.value ?? x.href ?? x.timestamp_value) : undefined; };
function pairs(x, out = []) {
  if (Array.isArray(x)) x.forEach(y => pairs(y, out));
  else if (x && typeof x === 'object') {
    if (x.label !== undefined && (x.value !== undefined || x.timestamp_value !== undefined)) out.push([x.label, x.value ?? x.timestamp_value]);
    for (const v of Object.values(x)) if (v && typeof v === 'object') pairs(v, out);
  }
  return out;
}
const list = a => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0]);

const days = {};
const at = d => (days[d] ||= { setup: false, bought: [], free: [], levels: {}, opened: [], achievements: 0 });

const sync = read('device_information/vr_device_sync_data.json');
const setup = lv(sync, 'Device setup time');
if (setup) at(day(setup)).setup = true;

for (const o of read('your_apps_and_content/your_orders.json')) {
  if (lv(o, 'Order status') !== 'Purchased') continue;
  const p = pairs(o);
  const apps = [...new Set(p.filter(([k]) => k === 'App name').map(([, v]) => fix(v)))];
  const prices = p.filter(([k]) => k === 'Price').map(([, v]) => parseFloat(String(v).replace(/[^\d.]/g, ''))).filter(n => !isNaN(n));
  const paid = prices.length ? Math.max(...prices) : 0;
  const d = at(day(o.timestamp));
  if (!apps.length) d.bought.push(`a Beat Saber music pack ($${paid.toFixed(2)})`);
  else if (!paid) d.free.push(...apps);
  else d.bought.push(apps.length > 1 ? `a bundle of ${list(apps)} ($${paid.toFixed(2)})` : `${apps[0]} ($${paid.toFixed(2)})`);
}

for (const w of read('worlds/worlds_visited.json')) {
  const name = fix(lv(w, 'Name'));
  if (!name || /^(Main Menu|Lobby|Social Lobby|Tutorials)$/.test(name)) continue;
  const id = (String(lv(w, 'URL') || '').match(/\/vr\/(\d+)/) || [])[1];
  const app = APP_IDS[id] || 'another app';
  ((at(day(w.timestamp)).levels[app] ||= [])).push(name);
}

for (const a of read('your_apps_and_content/apps.json')) {
  const used = lv(a, 'Last used');
  const name = fix(a.title || lv(a, 'Item name'));
  if (used && !QUIET.test(name)) at(day(used)).opened.push(name);
}

for (const a of read('your_apps_and_content/achievements.json')) {
  const t = lv(a, 'Unlock time');
  if (t) at(day(t)).achievements++;
}

// "The Greatest Show - Hard" + "The Greatest Show - Expert" -> "The Greatest Show (Hard/Expert)"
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

const lines = {};
for (const [d, x] of Object.entries(days)) {
  const parts = [];
  if (x.setup) parts.push('set up the Oculus Quest');
  if (x.bought.length) parts.push(`bought ${list(x.bought)}`);
  if (x.free.length) parts.push(`claimed free ${list(x.free)}`);
  for (const [app, names] of Object.entries(x.levels)) parts.push(`${app}, last played: ${levelList(names)}`);
  const opened = x.opened.filter(n => !x.levels[n]);
  if (opened.length) parts.push(`last opened ${list(opened)}`);
  if (x.achievements) parts.push(`${x.achievements} achievement${x.achievements > 1 ? 's' : ''} unlocked`);
  if (parts.length) lines[d] = `- **Meta Quest**: ${parts.join('; ')} — *Source: ${SOURCE}*`;
}

let created = 0, updated = 0;
for (const [d, line] of Object.entries(lines).sort()) {
  const file = path.join(DAILY, `${d}.md`);
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (existing.includes('**Meta Quest**')) continue;
  if (dry) { if (created + updated < 12) console.log(d, line); }
  if (!existing) {
    if (!dry) fs.writeFileSync(file, `# ${d}\n\n## Events\n${line}\n`);
    created++;
    continue;
  }
  const L = existing.split('\n');
  let i = L.findIndex(l => /^## Events/.test(l));
  if (i < 0) { L.splice(1, 0, '', '## Events'); i = 2; }
  let j = i + 1;
  while (j < L.length && !/^## /.test(L[j])) j++;
  while (j > i + 1 && L[j - 1].trim() === '') j--;
  L.splice(j, 0, line);
  if (!dry) fs.writeFileSync(file, L.join('\n'));
  updated++;
}
console.log(`${dry ? '[dry] ' : ''}${created + updated} days: ${created} new day files, ${updated} updated`);
