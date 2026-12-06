#!/usr/bin/env node
// Fetches what lib/context.js shows around a day and can't work out by itself:
//
//   weather   each day's high, low, rain, snow, wind, sunrise and sunset where the owner was living
//             (config.context.places, and trips that have lat and lon), from Open-Meteo's archive of the ERA5
//             reanalysis: every day since 1940, the last five or so days not yet in it
//   news      Wikipedia's Current events portal, one page a day since about 2002
//
// into _raw/context/. Only what isn't there yet is fetched, so run it again whenever; upkeep.js --run does.
// What is sent: a town's coordinates (two decimals) and dates to Open-Meteo, page titles to Wikipedia. Nothing
// about the owner or the archive.
//
//   node scripts/fetch-context.js [--weather] [--news] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--retry]
//   --retry asks again for days Wikipedia had no page for

const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const X = require('./lib/context');

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const value = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const both = !flag('--weather') && !flag('--news');
const AGENT = 'soul-dox-kit/0.1 (personal archive tool)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const shift = (day, n) => iso(Date.parse(`${day}T12:00:00Z`) + n * 864e5);
const today = iso(Date.now());
const places = (config.context || {}).places || [];
const FROM = value('--from') || (places[0] && places[0].from) || null;
const TO = value('--to') || today;

async function get(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': AGENT, Accept: 'application/json' } });
      if (res.ok) return await res.json();
      if (attempt >= 3 || (res.status < 500 && res.status !== 429)) throw new Error(`${res.status} ${res.statusText}`);
    } catch (e) { if (attempt >= 3) throw e; }
    await sleep(20000 * (attempt + 1));   // Wikipedia answers 429 when asked too fast: wait it out
  }
}

// ---- weather ----
// The archive gives sunrise and sunset on the place's standard time all year (no daylight saving), with the offset
// it used: kept as the moment itself, so they can be shown on the owner's clock.
const utcSeconds = (local, offset) => (local ? Math.round(Date.parse(`${local}:00Z`) / 1000) - (offset || 0) : null);
async function fetchWeather() {
  if (!FROM) { console.log('Weather: no config.context.places, so nowhere to ask about.'); return; }
  // which days are wanted for which place
  const want = new Map();   // key -> { name, lat, lon, days: [] }
  const last = shift(today, -6) < TO ? shift(today, -6) : TO;
  for (let day = FROM < '1940-01-01' ? '1940-01-01' : FROM; day <= last; day = shift(day, 1)) {
    const p = X.placeAt(day), key = p && X.placeKey(p);
    if (!key) continue;
    (want.get(key) || want.set(key, { name: p.name, lat: p.lat, lon: p.lon, days: [] }).get(key)).days.push(day);
  }
  fs.mkdirSync(path.join(X.DIR, 'weather'), { recursive: true });
  let added = 0;
  for (const [key, p] of want) {
    const file = X.weatherFile(key);
    const have = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { name: p.name, lat: p.lat, lon: p.lon, days: {} };
    const missing = p.days.filter((d) => !have.days[d]);
    if (!missing.length) continue;
    // runs of missing days, at most five years to a request
    const runs = [];
    for (const d of missing) {
      const run = runs[runs.length - 1];
      if (run && shift(run.to, 1) === d && d.slice(0, 4) - run.from.slice(0, 4) < 5) run.to = d; else runs.push({ from: d, to: d });
    }
    for (const run of runs) {
      const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${p.lat.toFixed(2)}&longitude=${p.lon.toFixed(2)}&start_date=${run.from}&end_date=${run.to}`
        + '&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum,weather_code,wind_speed_10m_max,sunrise,sunset,sunshine_duration,daylight_duration&timezone=auto';
      let j;
      try { j = await get(url); } catch (e) { console.log(`Weather: ${p.name} ${run.from} to ${run.to} failed (${e.message}); it will be asked for again next time.`); continue; }
      const d = j.daily || {};
      (d.time || []).forEach((day, i) => {
        if (d.temperature_2m_max[i] == null && d.weather_code[i] == null) return;   // not in the archive yet
        have.days[day] = [d.temperature_2m_max[i], d.temperature_2m_min[i], d.precipitation_sum[i], d.snowfall_sum[i], d.weather_code[i], d.wind_speed_10m_max[i],
          utcSeconds(d.sunrise[i], j.utc_offset_seconds), utcSeconds(d.sunset[i], j.utc_offset_seconds),
          d.daylight_duration[i] ? Math.round((100 * (d.sunshine_duration[i] || 0)) / d.daylight_duration[i]) / 100 : null];
        added++;
      });
      fs.writeFileSync(file, JSON.stringify(have));
      await sleep(1500);
    }
    console.log(`Weather: ${p.name}, ${Object.keys(have.days).length} days kept.`);
  }
  console.log(added ? `Weather: ${added} days added.` : 'Weather: nothing new to fetch.');
}

// ---- news ----
const entities = { amp: '&', nbsp: ' ', quot: '"', lt: '<', gt: '>', ndash: '–', mdash: '—' };
function clean(s) {
  let t = s;
  for (let i = 0; i < 4 && /\{\{[^{}]*\}\}/.test(t); i++) t = t.replace(/\{\{[^{}]*\}\}/g, '');   // templates, inner ones first
  return t
    .replace(/\[\[(?:File|Image|Category):[^\]]*\]\]/gi, '')
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1').replace(/\[\[([^\]]*)\]\]/g, '$1')
    .replace(/\[https?:\/\/[^\s\]]+(?:\s[^\]]*)?\]/g, '')       // the sources, which are links
    .replace(/'{2,}/g, '').replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&([a-z]+);/g, (m, n) => entities[n] ?? m)
    .replace(/\s+/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
}
// A day's page as [{ title, items: [[depth, text]] }]
function parseNews(wikitext) {
  const text = wikitext.replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[^>]*\/>/g, '').replace(/<ref[\s\S]*?<\/ref>/g, '')
    .replace(/\{\{Current events\s*\|[^\n]*?content\s*=/i, '').replace(/\}\}\s*$/, '');
  const sections = [];
  let now = null;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    const head = l.match(/^;\s*(.+)/) || l.match(/^'''(.+?)'''$/) || l.match(/^=+\s*(.+?)\s*=+$/);
    if (head) { now = { title: clean(head[1]), items: [] }; sections.push(now); continue; }
    const item = l.match(/^(\*+)\s*(.*)/);
    if (!item) continue;
    const words = clean(item[2]);
    if (!words) continue;
    if (!now) { now = { title: null, items: [] }; sections.push(now); }
    now.items.push([item[1].length, words]);
  }
  return sections.filter((s) => s.items.length);
}

async function fetchNews() {
  const dir = path.join(X.DIR, 'news');
  fs.mkdirSync(dir, { recursive: true });
  const first = FROM && FROM > '2002-01-01' ? FROM : '2002-01-01';
  const last = shift(today, -1) < TO ? shift(today, -1) : TO;
  const have = new Map();   // year -> Map(day -> entry)
  const yearOf = (y) => {
    if (!have.has(y)) {
      const m = new Map(), f = path.join(dir, `${y}.jsonl`);
      if (fs.existsSync(f)) for (const line of fs.readFileSync(f, 'utf8').split('\n')) { if (line.trim()) { try { const j = JSON.parse(line); m.set(j.day, j); } catch { /* torn */ } } }
      have.set(y, m);
    }
    return have.get(y);
  };
  const todo = [];
  for (let day = first; day <= last; day = shift(day, 1)) {
    const was = yearOf(day.slice(0, 4)).get(day);
    // a missing page is asked for again when the day is recent (not written yet) or with --retry
    if (!was || (was.missing && (flag('--retry') || day > shift(today, -30)))) todo.push(day);
  }
  if (!todo.length) { console.log('News: nothing new to fetch.'); return; }
  console.log(`News: ${todo.length} days to ask Wikipedia for…`);
  let found = 0;
  for (let i = 0; i < todo.length; i += 50) {
    const batch = todo.slice(i, i + 50);
    const titles = new Map(batch.map((d) => [`Portal:Current events/${X.wikiDate(d).replace(/_/g, ' ')}`, d]));
    let j;
    try {
      j = await get(`https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=revisions&rvprop=content&rvslots=main&titles=${encodeURIComponent([...titles.keys()].join('|'))}`);
    } catch (e) { console.log(`News: ${batch[0]} to ${batch[batch.length - 1]} failed (${e.message}); they will be asked for again next time.`); continue; }
    const touched = new Set();
    for (const p of (j.query && j.query.pages) || []) {
      const day = titles.get(p.title);
      if (!day) continue;
      const body = !p.missing && p.revisions && p.revisions[0] && p.revisions[0].slots.main.content;
      const sections = body ? parseNews(body) : [];
      yearOf(day.slice(0, 4)).set(day, sections.length ? { day, sections } : { day, missing: true });
      if (sections.length) found++;
      touched.add(day.slice(0, 4));
    }
    for (const y of touched) fs.writeFileSync(path.join(dir, `${y}.jsonl`), [...yearOf(y).values()].sort((a, b) => (a.day < b.day ? -1 : 1)).map((e) => JSON.stringify(e)).join('\n') + '\n');
    if ((i / 50) % 10 === 9) console.log(`  …${Math.min(i + 50, todo.length)} asked, ${found} found`);
    await sleep(2500);
  }
  console.log(`News: ${found} days added${found < todo.length ? `; ${todo.length - found} have no page` : ''}.`);
}

(async () => {
  if (both || flag('--weather')) await fetchWeather();
  if (both || flag('--news')) await fetchNews();
})().catch((e) => { console.error(e.message); process.exit(1); });
