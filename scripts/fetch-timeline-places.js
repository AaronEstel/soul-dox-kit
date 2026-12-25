#!/usr/bin/env node
// Name the places a Google Maps Timeline export visited (_raw/google/timeline/Timeline*.json): each visit's place,
// looked up once on OpenStreetMap's Nominatim (reverse geocoding) and saved by Google's place id in
// _raw/google/timeline/places.json with its name, road, area and town (never a house number).
// sources/google-timeline.js puts them on the day's Location line. Home (the place the export labels HOME) is
// never looked up.
//
// Nominatim allows one request a second and asks for an identifying client name: this sends a generic one and
// nothing about the owner.
//
// Usage: node scripts/fetch-timeline-places.js [--dry] [--no-read]

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { RAW } = require('./lib/paths');

const DIR = path.join(RAW, 'google', 'timeline'), OUT = path.join(DIR, 'places.json');
const UA = 'soul-dox-kit/1.0 (personal archive tool; reverse geocoding of own GPS tracks)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dry = process.argv.includes('--dry');

// a Nominatim answer -> what to call the place: its name (a park, a shop, a trail), else its road; plus area and town
function placeOf(j) {
  const a = j.address || {};
  const town = a.city || a.town || a.village || a.hamlet || a.municipality || a.county || '';
  const area = a.neighbourhood || a.suburb || a.quarter || '';
  const named = j.name && !/^\d/.test(j.name) ? j.name : '';
  return { name: named, road: a.road || a.path || a.footway || a.pedestrian || '', area, town, state: a.state || '', kind: j.type || j.class || '' };
}

async function main() {
  if (!fs.existsSync(DIR)) { console.log('timeline places: no _raw/google/timeline/'); return; }
  const places = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
  const want = new Map();
  for (const f of fs.readdirSync(DIR).filter((f) => /^Timeline.*\.json$/i.test(f))) {
    for (const s of JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')).semanticSegments || []) {
      const c = s.visit && !s.visit.hierarchyLevel && s.visit.topCandidate;
      if (!c || c.semanticType === 'HOME' || !c.placeId || places[c.placeId] || want.has(c.placeId)) continue;
      const m = /(-?[\d.]+)°?,\s*(-?[\d.]+)/.exec((c.placeLocation || {}).latLng || '');
      if (m) want.set(c.placeId, [+m[1], +m[2]]);
    }
  }
  if (dry) { console.log(`${want.size} places would be looked up`); return; }
  let looked = 0;
  for (const [id, p] of want) {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${p[0]}&lon=${p[1]}`;
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' } });
    if (!r.ok) { console.error(`Nominatim said ${r.status}; stopping (run again later)`); break; }
    places[id] = placeOf(await r.json());
    looked++;
    if (looked % 25 === 0) { fs.writeFileSync(OUT, JSON.stringify(places, null, 1)); console.log(`${looked} places looked up`); }
    await sleep(1100);
  }
  fs.writeFileSync(OUT, JSON.stringify(places, null, 1));
  console.log(`timeline places: ${Object.keys(places).length} named (${looked} new lookups)`);
  if (!process.argv.includes('--no-read')) spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'google-timeline'], { stdio: 'inherit' });
}

main().catch((e) => { console.error(e); process.exit(1); });
