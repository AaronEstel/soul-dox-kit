// When the owner was up, read from the clock times of what they did: the long quiet stretch of each night is the
// best guess at sleep the records allow. For a day this gives the time they were first seen after the night's quiet
// stretch and the time they were last seen before the next one, with what was seen (a message, a page opened, a
// song), plus the day's sleep from Google Fit when it recorded one.
//
// It is an estimate from absence. Quiet means nothing recorded, not asleep: reading a book, a party, a phone left
// in another room all look the same. So the stretch is the longest sleep that fits, and both ends say what they
// rest on. A day with too little recorded says nothing.
//
// Only what the owner did counts: messages they wrote, pages they opened, things they played, posted, bought or
// photographed. Mail received, other people's messages, calendar entries and a shared smart speaker don't. Texts
// and phone calls come without a direction in some exports, so a text counts only as part of an exchange (three
// or more in a conversation within twenty minutes).

const config = require('./config');
const store = require('./store');
const { localStamp, localMidnight } = require('./local-time');

const HOUR = 3600e3;
const norm = (s) => String(s || '').replace(/^@/, '').replace(/\s+/g, ' ').trim().toLowerCase();
const owner = (() => {
  const o = config.owner || {};
  return new Set([o.name, ...(o.displayNames || []), 'You', ...Object.values(o.handles || {}).flat()].filter(Boolean).map(norm));
})();
// plugin or plugin/kind whose records aren't the owner doing something at that moment
const PASSIVE = new Set([
  // photos: a camera's clock often carries no zone, and a picture filed at 4 AM would end the night there
  'gmail/received', 'google-calendar', 'alexa', 'linkedin', 'adb-backup/call', 'texts/call', 'google-voice', 'photos', 'facebook-old/like',
  'facebook-activity/tagged', 'discord-voice-log', 'steam/friend', 'nintendo/friend', 'snapchat/friend', 'telegram/joined', 'amazon',
  'netflix/other-watch', 'netflix/other-rating', 'netflix/other-search', 'google-tasks', 'google-drive', 'documents', 'phone-downloads', 'phone-apps', 'chrome-bookmarks', 'google-fit', 'beeminder',
]);
const EXCHANGE = new Set(['texts/text']);
// how a plugin's records are named as evidence ("first seen: Discord")
const names = new Map();
function nameOf(plugin) {
  if (!names.size) for (const p of require('./days').plugins().values()) names.set(p.id, p.name || p.id);
  return names.get(plugin) || plugin;
}

let query = null;
// The moments the owner was seen doing something on a day and the days beside it: [{ ms, plugin }], in order
function seen(days) {
  query ||= new Map();
  const key = days.length;
  if (!query.has(key)) {
    query.set(key, store.open().prepare(`SELECT plugin, kind, ms, author, thread FROM records
      WHERE day IN (${days.map(() => '?').join(', ')}) AND shadowed = 0 AND json_extract(rest, '$.time') IS NOT NULL ORDER BY ms`));
  }
  const rows = query.get(key).all(...days);
  const out = [];
  const talk = new Map();   // thread -> its direction-less messages' times
  for (const r of rows) if (EXCHANGE.has(`${r.plugin}/${r.kind}`)) (talk.get(r.thread) || talk.set(r.thread, []).get(r.thread)).push(r.ms);
  const exchanged = new Set();
  for (const [thread, times] of talk) {
    for (let i = 0; i + 2 < times.length; i++) if (times[i + 2] - times[i] <= 20 * 60e3) for (let j = i; j <= i + 2; j++) exchanged.add(`${thread}\n${times[j]}`);
  }
  for (const r of rows) {
    if (PASSIVE.has(r.plugin) || PASSIVE.has(`${r.plugin}/${r.kind}`)) continue;
    if (EXCHANGE.has(`${r.plugin}/${r.kind}`)) { if (!exchanged.has(`${r.thread}\n${r.ms}`)) continue; }
    else if (r.author != null && !owner.has(norm(r.author))) continue;
    out.push({ ms: r.ms, plugin: r.plugin });
  }
  return out;
}

const shift = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const MIN_QUIET = 3.5 * HOUR, MAX_QUIET = 14 * HOUR;

// The night's quiet stretch that ends on `day`: the longest gap between two things seen, of a length sleep could
// be, that starts after 6 PM the evening before and ends between 3 AM and 3 PM, with more going on within two
// hours either side of it. -> { from, to } (records) or null
function night(points, day) {
  const midnight = localMidnight(day);
  let best = null;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], gap = b.ms - a.ms;
    if (gap < MIN_QUIET || gap > MAX_QUIET) continue;
    if (a.ms < midnight - 6 * HOUR || b.ms < midnight + 3 * HOUR || b.ms > midnight + 15 * HOUR) continue;
    // both ends must be someone in the middle of things: something else seen within two hours before the stretch
    // and after it. Two lone posts twelve hours apart are a thin record, not a night's sleep.
    if (!(i > 0 && a.ms - points[i - 1].ms <= 2 * HOUR) || !(i + 2 < points.length && points[i + 2].ms - b.ms <= 2 * HOUR)) continue;
    if (!best || gap > best.to.ms - best.from.ms) best = { from: a, to: b };
  }
  return best;
}

const clock = (ms) => localStamp(ms).time;
const span = (ms) => { const m = Math.round(ms / 60e3); return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`; };

let fit = null;
// A day's wake window and what it rests on, or null when the day's records are too few to say anything:
// { up, upBy, down, downBy, downNextDay, quiet (the night before, as text), seen (how many things that day),
//   late (seen between midnight and 5 AM), fitSleep (text) }
function dayStats(day) {
  const points = seen([shift(day, -1), day, shift(day, 1)]);
  const midnight = localMidnight(day), next = localMidnight(shift(day, 1));
  const today = points.filter((p) => p.ms >= midnight && p.ms < next);
  const out = { seen: today.length };
  const before = night(points, day), after = night(points, shift(day, 1));
  if (before) Object.assign(out, { up: clock(before.to.ms), upBy: nameOf(before.to.plugin), quiet: `${clock(before.from.ms)}–${clock(before.to.ms)} (${span(before.to.ms - before.from.ms)})` });
  if (after) Object.assign(out, { down: clock(after.from.ms), downBy: nameOf(after.from.plugin), ...(after.from.ms >= next ? { downNextDay: true } : {}) });
  if (today.some((p) => p.ms < midnight + 5 * HOUR)) out.late = true;
  fit ||= store.open().prepare("SELECT data FROM records WHERE plugin = 'google-fit' AND day = ? AND data LIKE '%\"sleep\"%'");
  let secs = 0;
  for (const r of fit.all(day)) { try { const d = JSON.parse(r.data); if (d.type === 'sleep') secs += Number(d.secs) || 0; } catch { /* not that shape */ } }
  if (secs) out.fitSleep = span(secs * 1000);
  return out.up || out.down || out.fitSleep || out.late ? out : null;
}

// As one phrase: "up ~09:40 (Spotify), last seen 01:12 the next morning (Discord); quiet 01:30–09:40 (8h10m) the night before"
function describe(s) {
  if (!s) return '';
  const parts = [];
  if (s.up) parts.push(`first seen ${s.up} (${s.upBy})`);
  if (s.down) parts.push(`last seen ${s.down}${s.downNextDay ? ' after midnight' : ''} (${s.downBy})`);
  if (s.quiet) parts.push(`quiet ${s.quiet} the night before`);
  if (s.fitSleep) parts.push(`Fit sleep ${s.fitSleep}`);
  if (!s.up && !s.down && s.late) parts.push('seen between midnight and 5 AM');
  return parts.join('; ');
}

module.exports = { dayStats, describe, seen };
