// Google Fit, from Google Takeout (_raw/google/extracted/Takeout/Fit/): Daily activity metrics/YYYY-MM-DD.csv
// (steps, distance, calories, move minutes in 15-minute rows) and All Sessions/*.json (sleep and workouts).
// Timeline: a line a day for activity (days with under 100 steps and 5 active minutes are left out), one for sleep,
// one per kind of workout, and one for weight (All Data/raw_com.google.weight_*.json; the day's last reading).
// Walks with GPS (Activities/*.tcx) get a line each saying where they went, once scripts/fetch-fit-places.js has
// named the places (_raw/google/fit-places.json).

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Fit');
const fmt = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m`; };

module.exports = {
  id: 'google-fit',
  name: 'Google Fit',
  describe: 'Google Takeout → Fit; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Fit',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    const daily = path.join(dir(ctx), 'Daily activity metrics');
    for (const f of fs.existsSync(daily) ? fs.readdirSync(daily).filter((f) => /^\d{4}-\d{2}-\d{2}\.csv$/.test(f)).sort() : []) {
      let steps = 0, cals = 0, dist = 0, move = 0;
      for (const line of fs.readFileSync(path.join(daily, f), 'utf8').split('\n').slice(1)) {
        const c = line.split(',');
        steps += parseFloat(c[14]) || 0; cals += parseFloat(c[3]) || 0; dist += parseFloat(c[4]) || 0; move += parseFloat(c[2]) || 0;
      }
      yield { id: `day:${f}`, kind: 'activity', day: f.slice(0, 10), data: { steps: Math.round(steps), cals: Math.round(cals), dist: Math.round(dist), move: Math.round(move) }, ref: { file: ctx.rel(path.join(daily, f)) } };
    }
    const sess = path.join(dir(ctx), 'All Sessions');
    for (const f of fs.existsSync(sess) ? fs.readdirSync(sess).filter((f) => f.endsWith('.json')).sort() : []) {
      const s = JSON.parse(fs.readFileSync(path.join(sess, f), 'utf8'));
      const secs = s.duration ? parseFloat(s.duration) : 0;
      if (secs < 60) continue;
      // the file name starts with the session's (UTC) start, which is the day it's filed on
      yield { id: `session:${f}`, kind: s.fitnessActivity === 'sleep' ? 'sleep' : 'workout', day: f.slice(0, 10), data: { type: s.fitnessActivity, secs }, ref: { file: ctx.rel(path.join(sess, f)) } };
    }
    // where GPS-tracked walks went (scripts/fetch-fit-places.js names Fit/Activities/*.tcx into _raw/google/fit-places.json)
    const placesFile = path.join(ctx.RAW, 'google', 'fit-places.json');
    if (fs.existsSync(placesFile)) {
      for (const [f, p] of Object.entries(JSON.parse(fs.readFileSync(placesFile, 'utf8')))) {
        const m = f.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})_(\d{2})_(\d{2})(?:\.\d+)?([-+]\d{2})_(\d{2})_PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?_([^.]+)\.tcx$/);
        if (!m || !p.start) continue;
        const time = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}${m[5]}:${m[6]}`);
        const secs = (+(m[7] || 0)) * 3600 + (+(m[8] || 0)) * 60 + Math.round(+(m[9] || 0));
        if (Number.isFinite(time)) yield { id: `walk:${f}`, kind: 'walk', time, data: { start: p.start, far: p.far || null, km: p.km, secs, sport: m[10].replace(/[,_].*$/, '').toLowerCase() }, ref: { file: ctx.rel(path.join(dir(ctx), 'Activities', f)) } };
      }
    }
    // weight (All Data/raw_com.google.weight_*.json, in kg): each reading, from every app that wrote one
    const all = path.join(dir(ctx), 'All Data'), seen = new Set();
    for (const f of fs.existsSync(all) ? fs.readdirSync(all).filter((f) => /^raw_com\.google\.weight_/.test(f)).sort() : []) {
      let j; try { j = JSON.parse(fs.readFileSync(path.join(all, f), 'utf8')); } catch { continue; }
      for (const p of j['Data Points'] || []) {
        const kg = p.fitValue?.[0]?.value?.fpVal, time = Math.round(Number(p.startTimeNanos) / 1e6);
        if (!kg || !Number.isFinite(time) || seen.has(time)) continue;
        seen.add(time);
        yield { id: `weight:${time}`, kind: 'weight', time, data: { kg }, ref: { file: ctx.rel(path.join(all, f)) } };
      }
    }
  },

  lines(records, ctx) {
    const out = [];
    for (const r of records.filter((r) => r.kind === 'activity')) {
      const { steps, cals, dist, move } = r.data;
      if (steps < 100 && move < 5) continue;
      const parts = [`${steps.toLocaleString()} steps`];
      if (dist > 200) parts.push(`${(dist / 1000).toFixed(1)}km`);
      if (move > 0) parts.push(`${move} active min`);
      if (cals > 0) parts.push(`${cals} kcal`);
      out.push({ label: 'Google Fit', text: parts.join(', '), ref: r.ref });
    }
    const sleep = records.filter((r) => r.kind === 'sleep').at(-1);   // the day's last sleep session, as before
    if (sleep) out.push({ label: 'Google Fit (sleep)', text: `${(sleep.data.secs / 3600).toFixed(1)}h sleep`, ref: sleep.ref });
    const byType = new Map();
    for (const r of records.filter((r) => r.kind === 'workout')) {
      const t = byType.get(r.data.type) || byType.set(r.data.type, { n: 0, secs: 0 }).get(r.data.type);
      t.n++; t.secs += r.data.secs;
    }
    for (const [type, { n, secs }] of byType) {
      const name = type.charAt(0).toUpperCase() + type.slice(1);
      out.push({ label: 'Google Fit (workout)', text: n > 1 ? `${n}× ${name.toLowerCase()} (${fmt(secs)} total)` : `${name} (${fmt(secs)})`, ref: { file: `${ctx.rel(path.join(dir(ctx), 'All Sessions'))}/` } });
    }
    // a place: its name, else its road; with the area, and the town unless `town` says it's the same one
    const where = (p, town) => [p.name || p.road, p.area !== (p.name || p.road) ? p.area : '', p.town !== town ? p.town : ''].filter(Boolean).join(', ');
    for (const r of records.filter((r) => r.kind === 'walk').sort((a, b) => a.time - b.time)) {
      const { start, far, km, secs, sport } = r.data;
      const from = where(start, null);
      const to = far && where(far, start.town);
      const text = to && to !== from ? `from ${from} out to ${to} (${km} km out, ${fmt(secs)})` : `around ${from} (${fmt(secs)})`;
      out.push({ time: r.time, label: `Google Fit (${sport})`, text, ref: r.ref });
    }
    const weight = records.filter((r) => r.kind === 'weight').at(-1);
    if (weight) out.push({ label: 'Google Fit (weight)', text: `${(weight.data.kg * 2.20462).toFixed(1)} lb (${weight.data.kg.toFixed(1)} kg)`, ref: weight.ref });
    return out;
  },
};
