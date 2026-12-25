// Google Maps Timeline as the phone exports it (Android: Settings → Location → Location services → Timeline →
// Export Timeline data; it lives only on the phone, so no Takeout has it). Put each Timeline*.json in
// _raw/google/timeline/; a later export's segments replace an earlier one's. scripts/fetch-timeline-places.js
// names the places visited (places.json beside the exports); home is "home" and is never looked up.
// Timeline: one line for a day he went somewhere:
//   **Location**: Corner Market, Springfield (14:35–15:20); Shell, Riverton (15:31–15:36). 30 mi by car, 0.6 mi on foot (km unless context.units is 'us')
// Days spent at home get no line. The exports' raw positions aren't read.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'timeline');
const exportsIn = (ctx) => (fs.existsSync(dir(ctx)) ? fs.readdirSync(dir(ctx)).filter((f) => /^Timeline.*\.json$/i.test(f)) : []);
const MODE = { IN_PASSENGER_VEHICLE: 'by car', IN_VEHICLE: 'by car', WALKING: 'on foot', RUNNING: 'running', CYCLING: 'by bike', IN_TRAIN: 'by train', IN_BUS: 'by bus', IN_SUBWAY: 'by subway', IN_TRAM: 'by tram', IN_FERRY: 'by ferry', FLYING: 'by plane', MOTORCYCLING: 'by motorcycle' };
// a place: its name, else its road; with the area, and the town
const where = (p) => [p.name || p.road, p.area !== (p.name || p.road) ? p.area : '', p.town].filter(Boolean).join(', ');

module.exports = {
  id: 'google-timeline',
  name: 'Google Maps Timeline',
  describe: 'on the phone: Settings → Location → Location services → Timeline → Export Timeline data; put the file in _raw/google/timeline/',
  folder: 'google/timeline',
  detect: (ctx) => exportsIn(ctx).length > 0,
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const placesFile = path.join(dir(ctx), 'places.json');
    const places = fs.existsSync(placesFile) ? JSON.parse(fs.readFileSync(placesFile, 'utf8')) : {};
    // oldest export first, so that a later one's reading of a stretch of time is the one kept
    const files = exportsIn(ctx).map((f) => path.join(dir(ctx), f)).sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
    const byId = new Map();
    for (const file of files) {
      const ref = { file: ctx.rel(file) };
      for (const s of JSON.parse(fs.readFileSync(file, 'utf8')).semanticSegments || []) {
        const time = Date.parse(s.startTime), end = Date.parse(s.endTime);
        if (!Number.isFinite(time)) continue;
        if (s.visit) {
          if (s.visit.hierarchyLevel) continue;   // a place inside the place of the visit around it
          const c = s.visit.topCandidate || {};
          const home = c.semanticType === 'HOME';
          byId.set(`visit:${s.startTime}`, { id: `visit:${s.startTime}`, kind: 'visit', time, data: { end, home, place: home ? null : places[c.placeId] || null }, ref });
        } else if (s.activity) {
          const type = (s.activity.topCandidate || {}).type || 'UNKNOWN';
          byId.set(`move:${s.startTime}`, { id: `move:${s.startTime}`, kind: 'move', time, data: { end, mode: MODE[type] || type.toLowerCase().replace(/_/g, ' '), km: (s.activity.distanceMeters || 0) / 1000 }, ref });
        } else if (s.timelineMemory && s.timelineMemory.trip) {
          byId.set(`trip:${s.startTime}`, { id: `trip:${s.startTime}`, kind: 'trip', time, data: { end, km: s.timelineMemory.trip.distanceFromOriginKms || 0 }, ref });
        }
      }
    }
    yield* byId.values();
  },

  lines(records, ctx) {
    const tz = ctx.config.timezone;
    const hm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const short = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' });
    const span = (a, b) => (dayOf.format(a) === dayOf.format(b) ? `${hm.format(a)}–${hm.format(b)}` : `from ${hm.format(a)}, until ${short.format(b)} ${hm.format(b)}`);
    const sorted = [...records].sort((a, b) => a.time - b.time);
    const out = sorted.filter((r) => r.kind === 'visit' && !r.data.home);
    const moves = sorted.filter((r) => r.kind === 'move');
    if (!out.length && !moves.length) return [];

    const stops = out.map((r) => `${r.data.place ? where(r.data.place) : 'a place not yet named'} (${span(r.time, r.data.end)})`);
    const us = (ctx.config.context || {}).units === 'us', unit = us ? 'mi' : 'km', far = (n) => (us ? n / 1.609344 : n);
    const km = new Map();
    for (const m of moves) km.set(m.data.mode, (km.get(m.data.mode) || 0) + far(m.data.km));
    const went = [...km].filter(([, n]) => n >= 0.1).sort((a, b) => b[1] - a[1]).map(([mode, n]) => `${n >= 10 ? Math.round(n) : n.toFixed(1)} ${unit} ${mode}`);
    const trip = sorted.find((r) => r.kind === 'trip');
    const parts = [stops.join('; '), [went.join(', '), trip && trip.data.km ? `(a trip ${Math.round(far(trip.data.km))} ${unit} from home)` : ''].filter(Boolean).join(' ')].filter(Boolean);
    if (!parts.length) return [];
    const first = out[0] || moves[0];
    return [{ time: Math.min(first.time, (moves[0] || first).time), label: 'Location', text: parts.join('. '), ref: first.ref }];
  },
};
