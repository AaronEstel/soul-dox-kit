// What was going on around a day that no export wrote down: where the owner was living, the weather there, the
// holidays, the sky (lib/sky.js), the news, and when they seem to have been up (lib/day-stats.js). None of it is a
// source: it makes no day lines, no day exists because of it, and summaries don't go stale over it. Readers ask
// for it beside a day: source-dump.js prints a line under each day's heading, the viewer shows it above the day.
//
//   context: {
//     places: [{ from: '1990-05-01', name: 'Springfield, Illinois', lat: 39.8, lon: -89.65 }, …],   // homes, in order
//     birth: { date: '1990-05-01', time: '14:30', utcOffset: -6 },   // for the birth-chart transits; time optional
//     units: 'us' | 'metric',
//     dates: [{ on: '09-26', name: 'Petrov Day', from: 2016 }],      // lib/holidays.js
//   }
// A place with a `to` is a stay away (its weather shows for those days); a trip in config.trips that has no such
// entry shows by name, without weather.
// Coordinates are a town's, to a hundredth of a degree: the weather is a grid some kilometres across anyway.
//
// Weather and news are fetched by scripts/fetch-context.js into _raw/context/ (public material that can be fetched
// again, so it sits with the exports rather than in git).

const fs = require('fs');
const path = require('path');
const { RAW } = require('./paths');
const config = require('./config');
const { localMidnight, zoneAt } = require('./local-time');
const { sky } = require('./sky');
const { holidays } = require('./holidays');

const DIR = path.join(RAW, 'context');
const C = () => config.context || {};
const shift = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// ---- where ----
const placeKey = (p) => (Number.isFinite(p.lat) && Number.isFinite(p.lon) ? `${p.lat.toFixed(2)},${p.lon.toFixed(2)}` : null);
function placeAt(day) {
  // a stay away with coordinates of its own (a place with a `to`), then a trip by name, then home
  for (const p of C().places || []) if (p.to && p.from <= day && day <= p.to) return { name: p.name, away: true, ...(Number.isFinite(p.lat) ? { lat: p.lat, lon: p.lon } : {}) };
  for (const t of config.trips || []) {
    if (t.from <= day && day <= (t.to || t.from)) return { name: t.place || 'away', away: true, ...(Number.isFinite(t.lat) ? { lat: t.lat, lon: t.lon } : {}) };
  }
  let at = null;
  for (const p of C().places || []) if (!p.to && p.from <= day) at = p;
  return at ? { name: at.name, ...(Number.isFinite(at.lat) ? { lat: at.lat, lon: at.lon } : {}) } : null;
}

// ---- weather ----
// _raw/context/weather/<lat>,<lon>.json: { name, days: { 'YYYY-MM-DD': [high °C, low °C, rain+melted snow mm, snowfall cm, WMO code, wind km/h, sunrise and sunset (seconds UTC), the share of daylight with sun (0-1)] } }
const weatherFile = (key) => path.join(DIR, 'weather', `${key}.json`);
const loaded = new Map();
function cached(file, parse) {
  let st = null;
  try { st = fs.statSync(file); } catch { /* not fetched */ }
  const stamp = st ? `${st.size}:${st.mtimeMs}` : '-';
  const was = loaded.get(file);
  if (was && was.stamp === stamp) return was.value;
  let value = null;
  if (st) { try { value = parse(fs.readFileSync(file, 'utf8')); } catch { value = null; } }
  loaded.set(file, { stamp, value });
  return value;
}
const SKIES = [
  [[0], 'clear', '☀️'], [[1], 'mostly clear', '🌤️'], [[2], 'partly cloudy', '⛅'], [[3], 'overcast', '☁️'], [[45, 48], 'fog', '🌫️'],
  [[51, 53, 55], 'drizzle', '🌦️'], [[56, 57], 'freezing drizzle', '🌧️'], [[61], 'light rain', '🌧️'], [[63], 'rain', '🌧️'], [[65], 'heavy rain', '🌧️'],
  [[66, 67], 'freezing rain', '🌧️'], [[71], 'light snow', '🌨️'], [[73], 'snow', '🌨️'], [[75], 'heavy snow', '❄️'], [[77], 'snow grains', '🌨️'],
  [[80, 81], 'rain showers', '🌦️'], [[82], 'violent rain showers', '⛈️'], [[85, 86], 'snow showers', '🌨️'], [[95], 'thunderstorm', '⛈️'], [[96, 99], 'thunderstorm with hail', '⛈️'],
];
const one = (n) => (Math.round(n * 10) / 10).toString();
function weather(day, place = placeAt(day)) {
  const key = place && placeKey(place);
  if (!key) return null;
  const file = cached(weatherFile(key), JSON.parse);
  const d = file && file.days && file.days[day];
  if (!d) return null;
  const [hi, lo, rain, snow, code, wind, sunrise, sunset, sun] = d;
  const us = (C().units || 'us') === 'us';
  // The day's code is its worst hour, so one cloudy or drizzly hour would name the whole day. Rain and snow are
  // named when some was measured; otherwise the sky is how much of the daylight had sun.
  const wet = code >= 51 && (rain >= 1 || snow >= 0.3);
  const [, words, icon] = wet || sun == null ? SKIES.find(([codes]) => codes.includes(code)) || [null, '', '']
    : sun >= 0.7 ? [null, 'sunny', '☀️'] : sun >= 0.35 ? [null, 'sun and cloud', '⛅'] : [null, 'cloudy', '☁️'];
  const zone = zoneAt(localMidnight(day) + 12 * 3600e3);
  const out = { sky: words, icon, sunrise: sunrise ? clockOf(sunrise * 1000, zone) : null, sunset: sunset ? clockOf(sunset * 1000, zone) : null };
  if (hi != null) out.high = us ? `${Math.round(hi * 1.8 + 32)}°F` : `${Math.round(hi)}°C`;
  if (lo != null) out.low = us ? `${Math.round(lo * 1.8 + 32)}°F` : `${Math.round(lo)}°C`;
  if (snow >= 0.3) out.snow = us ? `${one(snow / 2.54)} in of snow` : `${one(snow)} cm of snow`;
  else if (rain >= 1) out.rain = us ? `${(rain / 25.4).toFixed(2)} in of rain` : `${one(rain)} mm of rain`;
  if (wind >= 40) out.wind = us ? `wind to ${Math.round(wind / 1.609)} mph` : `wind to ${Math.round(wind)} km/h`;
  out.text = [out.high && out.low ? `${out.high} / ${out.low}` : out.high || out.low, words, out.snow || out.rain, out.wind].filter(Boolean).join(', ');
  return out;
}

// ---- news ----
// _raw/context/news/YYYY.jsonl: { day, sections: [{ title, items: [[depth, text], …] }] } or { day, missing: true },
// from Wikipedia's Current events portal (one page a day since 2002 or so)
function newsYear(year) {
  return cached(path.join(DIR, 'news', `${year}.jsonl`), (text) => {
    const days = new Map();
    for (const line of text.split('\n')) { if (!line.trim()) continue; try { const j = JSON.parse(line); days.set(j.day, j); } catch { /* a torn line */ } }
    return days;
  }) || new Map();
}
function news(day) {
  const n = newsYear(day.slice(0, 4)).get(day);
  return n && !n.missing && n.sections && n.sections.length ? { sections: n.sections, source: 'Wikipedia, Current events portal', url: `https://en.wikipedia.org/wiki/Portal:Current_events/${wikiDate(day)}` } : null;
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const wikiDate = (day) => `${+day.slice(0, 4)}_${MONTHS[+day.slice(5, 7) - 1]}_${+day.slice(8)}`;
// the day's stories as their top lines: the named subjects, or the first words of stories that have none
function headlines(n, max = 12) {
  const out = [];
  for (const s of n.sections) for (const [depth, text] of s.items) if (depth === 1) out.push(text.length > 110 ? `${text.slice(0, 107).replace(/\s+\S*$/, '')}…` : text);
  return out.length > max ? [...out.slice(0, max), `and ${out.length - max} more`] : out;
}

// ---- the day ----
// HH:MM on a zone's clock, as day lines write times
function clockOf(ms, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
const offsetOf = (ms, zone) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - Math.floor(ms / 60e3) * 60e3;
};

// Everything known around a day. stats: false leaves out the wake window (it asks the store); news: false the news.
function dayContext(day, { stats = true, withNews = true } = {}) {
  const from = localMidnight(day), to = localMidnight(shift(day, 1));
  const zone = zoneAt(from + 12 * 3600e3);
  const place = placeAt(day);
  const s = sky(from, to, C().birth || null);
  const out = { day, place, weather: weather(day, place), holidays: holidays(day), sky: s, notes: [] };
  if (s.moon.at) s.moon.time = clockOf(s.moon.at, zone);
  if (s.season) s.season.time = clockOf(s.season.at, zone);
  // the clocks changing shows as a day that isn't 24 hours long
  const jump = offsetOf(to + 3600e3, zone) - offsetOf(from - 3600e3, zone);
  if (jump && zoneAt(from - 3600e3) === zoneAt(to + 3600e3)) out.notes.push(jump > 0 ? 'Clocks go forward an hour (daylight saving begins)' : 'Clocks go back an hour (daylight saving ends)');
  if (withNews) out.news = news(day);
  if (stats) {
    const D = require('./day-stats');
    const st = D.dayStats(day);
    if (st) out.stats = { ...st, text: D.describe(st) };
  }
  return out;
}

// What an astrologer would add, as short phrases
function astrology(s) {
  const out = [];
  if (s.sun.enters) out.push(`sun enters ${s.sun.sign}`);
  out.push(...s.stations);
  if (s.retrograde.includes('Mercury')) out.push('Mercury retrograde');
  out.push(...(s.transits || []));
  return out;
}

// One line for a reader of many days:
// "Thanksgiving · Springfield, Illinois: 34°F / 21°F, snow, 2.1 in of snow · Full moon · first seen 09:40 (Spotify); …"
function line(c) {
  const parts = [...c.holidays, ...c.notes];
  if (c.place && c.place.away) parts.push(`away: ${c.place.name}${c.weather ? `, ${c.weather.text}` : ''}`);
  else if (c.weather) parts.push(`${c.place.name}: ${c.weather.text}`);
  const m = c.sky.moon;
  if (m.at) parts.push(`${m.phase}${m.eclipse ? `, ${m.eclipse[0].toLowerCase()}${m.eclipse.slice(1)}` : ''}`);
  if (c.sky.season) parts.push(c.sky.season.name);
  // (the astrology is the viewer's: three weeks of "Mercury retrograde" tell a reader of the month nothing)
  if (c.stats && c.stats.text) parts.push(c.stats.text);
  return parts.join(' · ');
}

module.exports = { dayContext, line, astrology, placeAt, placeKey, weather, weatherFile, news, headlines, wikiDate, DIR };
