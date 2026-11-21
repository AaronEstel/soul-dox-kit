// Google Calendar, from Google Takeout (_raw/google/extracted/Takeout/Calendar/*.ics, one file per calendar).
// One record per event, on the date it starts (as written: a calendar date, not converted); cancelled and declined
// events are left out. Calendars in config.calendar.quietNames aren't named on their lines.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Calendar');
const unescape = (v) => v.replace(/\\,/g, ',').replace(/\\n/g, ' ').trim();

function events(text) {
  const out = [];
  let cur = null;
  for (const line of text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/)) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT' && cur) { out.push(cur); cur = null; continue; }
    if (!cur) continue;
    const c = line.indexOf(':');
    if (c < 0) continue;
    const key = line.slice(0, c).split(';')[0].toUpperCase(), val = line.slice(c + 1).trim();
    if (key === 'DTSTART') { const d = val.replace(/[TZ]/g, '').slice(0, 8); cur.start = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`; }
    else if (key === 'SUMMARY') cur.summary = unescape(val);
    else if (key === 'DESCRIPTION') cur.description = unescape(val);
    else if (key === 'LOCATION') cur.location = val.replace(/\\,/g, ',').trim();
    else if (key === 'STATUS') cur.status = val;
    else if (key === 'PARTSTAT') cur.partstat = val;
  }
  return out;
}

module.exports = {
  id: 'google-calendar',
  name: 'Google Calendar',
  describe: 'Google Takeout → Calendar; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Calendar',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'file',   // calendar lines get curated (addresses, booking details taken out): a day citing the file has had its events
  keep: false,                         // the calendar as it stands: an event that was moved or cancelled shouldn't stay on its old day
  dump: false,

  *read(ctx) {
    const quiet = (ctx.config.calendar || {}).quietNames || [];
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.endsWith('.ics'))) {
      const cal = f.replace('.ics', '');
      for (const [i, e] of events(fs.readFileSync(path.join(dir(ctx), f), 'utf8')).entries()) {
        if (!e.start || !e.summary || e.status === 'CANCELLED' || e.partstat === 'DECLINED') continue;
        const parts = [`**${e.summary}**`];
        if (e.location) parts.push(`at ${e.location}`);
        if (e.description && e.description.length > 2 && e.description !== e.summary) parts.push(`— ${e.description.slice(0, 120)}${e.description.length > 120 ? '…' : ''}`);
        yield { id: `${f}:${i}`, kind: 'event', day: e.start, text: e.summary, data: { cal: quiet.includes(cal) ? '' : ` [${cal}]`, line: parts.join(' ') }, ref: { file: ctx.rel(path.join(dir(ctx), f)) } };
      }
    }
  },

  lines: (records) => records.map((r) => ({ label: 'Google Calendar', after: r.data.cal, text: r.data.line, ref: r.ref })),
};
