// Google Calendar, from Google Takeout (_raw/google/extracted/Takeout/Calendar/*.ics, one file per calendar).
// One record per event, or per occurrence of a repeating one (RRULE: daily, weekly, monthly, yearly, with INTERVAL,
// COUNT, UNTIL, BYDAY, BYMONTHDAY and BYMONTH), up to the day the calendar was exported; EXDATEs and occurrences
// moved or changed (RECURRENCE-ID) are left to the event that replaces them. A timed event is placed by its moment
// (UTC, a TZID, or the calendar's own zone for a floating time), so it falls on the owner's local day and shows
// its time; an all-day event keeps its calendar date. Cancelled events and ones the owner declined are left out.
// Other attendees are named on the line. Calendars in config.calendar.quietNames aren't named on their lines. An
// event that's on two calendars at the same time (one shared into the other) makes one line.
// scripts/fetch-google-calendar.js keeps today's copy of each calendar in _raw/google/calendar-live/ (over CalDAV);
// where it has a calendar, that copy is read in place of the Takeout's. Its events still cite the Takeout's file
// when there is one, so days whose calendar lines were curated against that file stay as they are.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Calendar');
const live = (ctx) => path.join(ctx.RAW, 'google', 'calendar-live');
const icsIn = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.ics')) : []);
const unescape = (v) => v.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();
const DAY = 864e5;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MAX = 3000;   // occurrences of one event at most

// ms UTC of a wall-clock time in `zone`
function wallToUtc(w, zone) {
  const wall = Date.UTC(w.y, w.m, w.d, w.h, w.mi);
  if (!zone || zone === 'UTC') return wall;
  const at = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(ms)).map((x) => [x.type, +x.value]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  const first = wall - (at(wall) - wall);
  return first - (at(first) - wall);   // twice, for a time near a daylight-saving change
}
// a DTSTART-like value with its params -> { allDay, w (wall parts), zone, utc }
function stamp(params, val, calZone) {
  const m = val.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const w = { y: +m[1], m: +m[2] - 1, d: +m[3], h: +(m[4] || 0), mi: +(m[5] || 0) };
  if (!m[4] || /VALUE=DATE(?!-)/i.test(params)) return { allDay: true, w };
  const zone = m[7] ? 'UTC' : (params.match(/TZID=([^;:]+)/i) || [])[1] || calZone;
  return { allDay: false, w, zone };
}
const dayStr = (w) => new Date(Date.UTC(w.y, w.m, w.d)).toISOString().slice(0, 10);
const keyOf = (s) => (s.allDay ? dayStr(s.w) : String(wallToUtc(s.w, s.zone)));

function events(text) {
  const out = [];
  let cur = null;
  const calZone = (text.match(/^X-WR-TIMEZONE:(.+)$/m) || [])[1]?.trim() || null;
  for (const line of text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    if (line === 'BEGIN:VEVENT') { cur = { attendees: [], exdates: [] }; continue; }
    if (line === 'END:VEVENT' && cur) { out.push(cur); cur = null; continue; }
    if (!cur) continue;
    const c = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    if (c < 0) continue;
    const head = line.slice(0, c), val = line.slice(c + 1).trim();
    const key = head.split(';')[0].toUpperCase(), params = head.slice(key.length);
    if (key === 'DTSTART') cur.start = stamp(params, val, calZone);
    else if (key === 'RECURRENCE-ID') cur.recurrenceId = stamp(params, val, calZone);
    else if (key === 'EXDATE') for (const v of val.split(',')) { const s = stamp(params, v, calZone); if (s) cur.exdates.push(s); }
    else if (key === 'RRULE') cur.rrule = Object.fromEntries(val.split(';').map((p) => p.split('=')));
    else if (key === 'UID') cur.uid = val;
    else if (key === 'SUMMARY') cur.summary = unescape(val);
    else if (key === 'DESCRIPTION') cur.description = unescape(val);
    else if (key === 'LOCATION') cur.location = unescape(val);
    else if (key === 'STATUS') cur.status = val;
    else if (key === 'ATTENDEE') {
      const p = (k) => (params.match(new RegExp(`;${k}="?([^";]*)"?`, 'i')) || [])[1] || '';
      cur.attendees.push({ email: val.replace(/^mailto:/i, '').toLowerCase(), name: p('CN'), status: p('PARTSTAT').toUpperCase(), type: p('CUTYPE').toUpperCase() });
    }
  }
  return out;
}

// the wall-clock starts of a repeating event, through `end` (ms)
function* occurrences(e, end) {
  const r = e.rrule, s = e.start.w, freq = r.FREQ, step = Math.max(1, +(r.INTERVAL || 1));
  const count = r.COUNT ? +r.COUNT : Infinity;
  let until = Infinity;
  if (r.UNTIL) {
    const u = stamp(/T/.test(r.UNTIL) ? '' : ';VALUE=DATE', r.UNTIL, 'UTC');
    until = u ? (u.allDay ? Date.UTC(u.w.y, u.w.m, u.w.d) + DAY - 1 : wallToUtc(u.w, 'UTC')) : Infinity;
  }
  const byDay = (r.BYDAY || '').split(',').filter(Boolean).map((x) => { const m = x.match(/^([+-]?\d+)?([A-Z]{2})$/); return m && { n: m[1] ? +m[1] : 0, wd: WEEKDAYS.indexOf(m[2]) }; }).filter(Boolean);
  const byMonthDay = (r.BYMONTHDAY || '').split(',').filter(Boolean).map(Number);
  const byMonth = (r.BYMONTH || '').split(',').filter(Boolean).map((x) => +x - 1);
  const startUtc = Date.UTC(s.y, s.m, s.d);
  const at = (t) => { const d = new Date(t); return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: s.h, mi: s.mi }; };
  const moment = (w) => (e.start.allDay ? Date.UTC(w.y, w.m, w.d) : wallToUtc(w, e.start.zone));
  // the days of one month a monthly or yearly rule picks
  const inMonth = (y, m) => {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), days = [];
    if (byMonthDay.length) for (const md of byMonthDay) { const d = md > 0 ? md : last + md + 1; if (d >= 1 && d <= last) days.push(d); }
    else if (byDay.length) {
      for (const { n, wd } of byDay) {
        const all = [];
        for (let d = 1; d <= last; d++) if (new Date(Date.UTC(y, m, d)).getUTCDay() === wd) all.push(d);
        if (!n) days.push(...all); else { const d = n > 0 ? all[n - 1] : all[all.length + n]; if (d) days.push(d); }
      }
    } else if (s.d <= last) days.push(s.d);
    return days.sort((a, b) => a - b).map((d) => Date.UTC(y, m, d));
  };
  let n = 1;
  yield { y: s.y, m: s.m, d: s.d, h: s.h, mi: s.mi };   // DTSTART is the first occurrence, whether or not the rule picks it
  for (let period = 0; n < count && period < 5000; period++) {
    let days = [];
    if (freq === 'DAILY') days = [startUtc + period * step * DAY];
    else if (freq === 'WEEKLY') {
      const weekStart = startUtc - new Date(startUtc).getUTCDay() * DAY + period * step * 7 * DAY;
      const wds = byDay.length ? byDay.map((b) => b.wd) : [new Date(startUtc).getUTCDay()];
      days = [...new Set(wds)].sort((a, b) => a - b).map((wd) => weekStart + wd * DAY);
    } else if (freq === 'MONTHLY') {
      const mm = s.m + period * step;
      days = inMonth(s.y + Math.floor(mm / 12), ((mm % 12) + 12) % 12);
    } else if (freq === 'YEARLY') {
      const y = s.y + period * step;
      days = (byMonth.length ? byMonth : [s.m]).flatMap((m) => (byMonthDay.length || byDay.length ? inMonth(y, m) : s.d <= new Date(Date.UTC(y, m + 1, 0)).getUTCDate() ? [Date.UTC(y, m, s.d)] : []));
    } else return;
    for (const t of days) {
      if (t <= startUtc) continue;
      const w = at(t), ms = moment(w);
      if (ms > until || ms > end || n >= count || n >= MAX) return;
      n++;
      yield w;
    }
    if (days.length && Math.min(...days) > end) return;
  }
}

module.exports = {
  id: 'google-calendar',
  name: 'Google Calendar',
  describe: 'Google Takeout → Calendar; unzip into _raw/google/extracted/',
  folder: ['google/extracted/Takeout/Calendar', 'google/calendar-live'],
  detect: (ctx) => fs.existsSync(dir(ctx)) || icsIn(live(ctx)).length > 0,
  dedupe: 'file',   // calendar lines get curated (addresses, booking details taken out): a day citing the file has had its events
  keep: false,                         // the calendar as it stands: an event that was moved or cancelled shouldn't stay on its old day
  dump: false,

  *read(ctx) {
    const quiet = (ctx.config.calendar || {}).quietNames || [];
    const mine = new Set((ctx.config.owner.emails || []).map((x) => x.toLowerCase()));
    const fresh = new Set(icsIn(live(ctx)));
    for (const f of [...new Set([...icsIn(dir(ctx)), ...fresh])]) {
      const from = fresh.has(f) ? path.join(live(ctx), f) : path.join(dir(ctx), f), cal = f.replace('.ics', '');
      const file = fs.existsSync(path.join(dir(ctx), f)) ? path.join(dir(ctx), f) : from;   // what its lines cite
      const end = fs.statSync(from).mtimeMs;   // the export: a repeating event is followed up to the day it was taken
      const evs = events(fs.readFileSync(from, 'utf8'));
      const moved = new Set(evs.filter((e) => e.recurrenceId && e.uid).map((e) => `${e.uid}|${keyOf(e.recurrenceId)}`));
      for (const [i, e] of evs.entries()) {
        if (!e.start || !e.summary || e.status === 'CANCELLED') continue;
        if (e.attendees.some((a) => mine.has(a.email) && a.status === 'DECLINED')) continue;
        const parts = [`**${e.summary}**`];
        if (e.location) parts.push(`at ${e.location}`);
        if (e.description && e.description.length > 2 && e.description !== e.summary) parts.push(`— ${e.description.slice(0, 120)}${e.description.length > 120 ? '…' : ''}`);
        const others = e.attendees.filter((a) => !mine.has(a.email) && a.type !== 'RESOURCE' && !/resource\.calendar|group\.calendar/.test(a.email) && a.status !== 'DECLINED')
          .map((a) => (a.name && !a.name.includes('@') ? a.name : null)).filter(Boolean);
        const unnamed = e.attendees.filter((a) => !mine.has(a.email) && a.type !== 'RESOURCE' && a.status !== 'DECLINED').length - others.length;
        if (others.length || unnamed > 0) {
          const shown = others.slice(0, 5), rest = others.length - shown.length + Math.max(0, unnamed);
          parts.push(`(with ${[...shown, ...(rest ? [`${rest} other${rest > 1 ? 's' : ''}`] : [])].join(', ')})`);
        }
        const freq = e.rrule && !e.recurrenceId ? { DAILY: 'daily', WEEKLY: +(e.rrule.INTERVAL || 1) > 1 ? `every ${e.rrule.INTERVAL} weeks` : 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' }[e.rrule.FREQ] : null;
        const base = { kind: 'event', text: e.summary, ref: { file: ctx.rel(file) } };
        const data = (repeat) => ({ cal: quiet.includes(cal) ? '' : ` [${cal}]`, line: `${parts.join(' ')}${repeat ? ` (repeats ${repeat})` : ''}`, summary: e.summary });
        const when = (w) => (e.start.allDay ? { day: dayStr(w) } : { time: wallToUtc(w, e.start.zone) });
        if (!freq) { yield { ...base, id: `${f}:${i}`, ...when(e.start.w), data: data(null) }; continue; }
        const skip = new Set([...e.exdates.map(keyOf), ...[...moved].filter((k) => k.startsWith(`${e.uid}|`)).map((k) => k.slice(e.uid.length + 1))]);
        let n = 0;
        for (const w of occurrences(e, end)) {
          const k = keyOf({ ...e.start, w });
          if (!skip.has(k)) yield { ...base, id: `${f}:${i}:${n}`, ...when(w), data: data(n ? freq : null) };
          n++;
        }
      }
    }
  },

  lines(records) {
    const seen = new Set(), out = [];
    for (const r of [...records].sort((a, b) => (a.time || 0) - (b.time || 0))) {
      const k = `${r.time || r.day}|${r.data.summary}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ ...(Number.isFinite(r.time) ? { time: r.time } : {}), label: 'Google Calendar', after: r.data.cal, text: r.data.line, ref: r.ref });
    }
    return out;
  },
};
