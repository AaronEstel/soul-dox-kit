// The owner's wall-clock zone at a given moment. config.timezone is the zone by default; config.timezones lists
// moves, [{ from: 'YYYY-MM-DD', zone: 'America/Los_Angeles' }, ...] in order, each zone in force from that day
// (UTC) until the next one's.
const config = require('./config');

const moves = (config.timezones || [])
  .map((m) => ({ from: Date.parse(`${m.from}T00:00:00Z`), zone: m.zone }))
  .filter((m) => Number.isFinite(m.from) && m.zone)
  .sort((a, b) => a.from - b.from);

function zoneAt(ms) {
  let zone = config.timezone;
  for (const m of moves) if (m.from <= ms) zone = m.zone;
  return zone;
}

const formatters = new Map();
function partsIn(zone, ms) {
  if (!formatters.has(zone)) {
    formatters.set(zone, new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }));
  }
  const p = Object.fromEntries(formatters.get(zone).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  if (p.hour === '24') p.hour = '00';
  return p;
}

// { day: 'YYYY-MM-DD', time: 'HH:MM' } on the owner's clock at that moment
function localStamp(ms) {
  const p = partsIn(zoneAt(ms), ms);
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

// ms UTC of local midnight starting the day 'YYYY-MM-DD'
function localMidnight(day) {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const zone = zoneAt(guess);
  const p = partsIn(zone, guess);
  const offset = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - guess;
  return guess - offset;
}

module.exports = { zoneAt, localStamp, localMidnight };
