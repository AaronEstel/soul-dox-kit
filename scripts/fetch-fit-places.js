#!/usr/bin/env node
// Name the places Google Fit's GPS tracks went (Takeout's Fit/Activities/*.tcx): for each track with positions,
// where it started and the point farthest from the start, looked up on OpenStreetMap's Nominatim (reverse
// geocoding). Saves _raw/google/fit-places.json { "<tcx file>": { start, far, km } } with each place's name, road,
// area and town (never a house number); sources/google-fit.js puts them on a line per walk.
//
// Nominatim allows one request a second and asks for an identifying client name: this sends a generic one and
// nothing about the owner. Places are cached by position (rounded to about 100 m) in _raw/google/fit-geocode.json,
// so a later run looks up only new ones.
//
// Usage: node scripts/fetch-fit-places.js [--dry]

const fs = require('fs');
const path = require('path');
const { RAW } = require('./lib/paths');

const DIR = path.join(RAW, 'google', 'extracted', 'Takeout', 'Fit', 'Activities');
const OUT = path.join(RAW, 'google', 'fit-places.json'), CACHE = path.join(RAW, 'google', 'fit-geocode.json');
const UA = 'soul-dox-kit/1.0 (personal archive tool; reverse geocoding of own GPS tracks)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rad = (d) => (d * Math.PI) / 180;
const km = (a, b) => 6371 * 2 * Math.asin(Math.sqrt(Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2));
const load = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {});

// a Nominatim answer -> what to call the place: its name (a park, a shop, a trail), else its road; plus area and town
function placeOf(j) {
  const a = j.address || {};
  const town = a.city || a.town || a.village || a.hamlet || a.municipality || a.county || '';
  const area = a.neighbourhood || a.suburb || a.quarter || '';
  const named = j.name && !/^\d/.test(j.name) ? j.name : '';
  return { name: named, road: a.road || a.path || a.footway || a.pedestrian || '', area, town, kind: j.type || j.class || '' };
}

async function main() {
  const dry = process.argv.includes('--dry');
  const out = load(OUT), cache = load(CACHE);
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.tcx')).sort();
  let looked = 0;
  for (const f of files) {
    if (out[f]) continue;
    const xml = fs.readFileSync(path.join(DIR, f), 'utf8');
    const pts = [...xml.matchAll(/<LatitudeDegrees>([-\d.]+)<\/LatitudeDegrees>\s*<LongitudeDegrees>([-\d.]+)<\/LongitudeDegrees>/g)].map((m) => [+m[1], +m[2]]);
    if (pts.length < 2) continue;
    const start = pts[0];
    const far = pts.reduce((best, p) => (km(start, p) > km(start, best) ? p : best), start);
    const entry = { km: +km(start, far).toFixed(2) };
    for (const [which, p] of [['start', start], ['far', far]]) {
      if (which === 'far' && entry.km < 0.15) continue;   // a walk that didn't leave the block
      const key = `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
      if (!cache[key]) {
        if (dry) { looked++; continue; }
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&addressdetails=1&lat=${p[0]}&lon=${p[1]}`;
        const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
        if (!r.ok) { console.error(`${f}: ${r.status}; stopping (run again later)`); fs.writeFileSync(CACHE, JSON.stringify(cache)); fs.writeFileSync(OUT, JSON.stringify(out, null, 1)); return; }
        cache[key] = placeOf(await r.json());
        looked++;
        await sleep(1100);
      }
      entry[which] = cache[key];
    }
    if (!dry) out[f] = entry;
    if (looked && looked % 25 === 0 && !dry) { fs.writeFileSync(CACHE, JSON.stringify(cache)); fs.writeFileSync(OUT, JSON.stringify(out, null, 1)); console.log(`${looked} places looked up`); }
  }
  if (dry) { console.log(`${looked} places would be looked up`); return; }
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  console.log(`fit-places: ${Object.keys(out).length} tracks named (${looked} new lookups)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
