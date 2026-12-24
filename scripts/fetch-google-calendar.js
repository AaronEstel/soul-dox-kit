#!/usr/bin/env node
// Google Calendar as it stands today, over CalDAV (the calendar protocol Google offers to calendar apps): every
// calendar the account shows, each written whole to _raw/google/calendar-live/<calendar name>.ics, in the shape
// Google Takeout exports one. sources/google-calendar.js reads these in place of the Takeout's copy of the same
// calendar, so the timeline follows the calendar daily instead of from export to export.
//
// It only reads (PROPFIND and REPORT; nothing is created, changed or answered). It signs in with the address and
// app password that scripts/fetch-gmail.js uses: GMAIL_USER and GMAIL_APP_PASSWORD in the data repo's .env.
//
// Usage: node scripts/fetch-google-calendar.js [--dry] [--no-read]

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');
const { env } = require('./lib/upkeep');

const OUT = path.join(RAW, 'google', 'calendar-live');
const HOST = 'https://www.google.com';
const dry = process.argv.includes('--dry');

const user = env().GMAIL_USER, pass = (env().GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
if (!user || !pass) { console.error('GMAIL_USER and GMAIL_APP_PASSWORD are needed in .env (see scripts/fetch-gmail.js)'); process.exit(1); }
const auth = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

async function dav(url, method, depth, body) {
  const r = await fetch(url, { method, headers: { Authorization: auth, Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' }, body });
  if (r.status === 401) throw new Error('Google refused the sign-in: check GMAIL_USER, and make a new app password if this one was revoked');
  if (r.status !== 207) throw new Error(`${method} said ${r.status}`);
  return r.text();
}
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const responses = (xml) => [...xml.matchAll(/<D:response\b[^>]*>([\s\S]*?)<\/D:response>/g)].map((m) => m[1]);
const safeName = (s) => s.replace(/[\\/:*?"<>|]/g, '_').trim();

(async () => {
  // the account's calendars
  const home = `${HOST}/calendar/dav/${encodeURIComponent(user)}/`;
  const list = await dav(home, 'PROPFIND', '1', '<d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/></d:prop></d:propfind>');
  const calendars = responses(list).filter((r) => /<caldav:calendar\s*\/>/.test(r))
    .map((r) => ({ href: unxml((r.match(/<D:href>([^<]+)/) || [])[1] || ''), name: unxml((r.match(/<D:displayname>([^<]*)/) || [])[1] || '') })).filter((c) => c.href && c.name)
    // Google's own calendars of public holidays and the like aren't the owner's events (a Takeout leaves them out too)
    .filter((c) => !/(%23|#)(holiday|contacts|weather|weeknum)|group\.v\.calendar\.google\.com/i.test(c.href) && !/^(Holidays in |Birthdays$|Week Numbers$|Phases of the Moon$)/i.test(c.name)
      && !((config.calendar || {}).skip || []).includes(c.name));   // config.calendar.skip: others not wanted, by name
  if (!calendars.length) throw new Error('Google listed no calendars');

  const zone = config.timezone || 'UTC';
  let total = 0;
  const said = [];
  for (const cal of calendars) {
    // every event of the calendar, each as Google keeps it (a repeating event with its exceptions comes as one piece)
    const xml = await dav(HOST + cal.href, 'REPORT', '1', '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>');
    const events = [];
    for (const r of responses(xml)) {
      const data = unxml((r.match(/<caldav:calendar-data[^>]*>([\s\S]*?)<\/caldav:calendar-data>/) || [])[1] || '');
      // without its reminders: an alarm carries a summary and description of its own ("Alarm notification"), which
      // a reader of the event would take for the event's
      for (const m of data.matchAll(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g)) events.push(m[0].replace(/BEGIN:VALARM[\s\S]*?END:VALARM\r?\n?/g, '').replace(/\r?\n/g, '\r\n'));
    }
    total += events.length;
    said.push(`${cal.name === user ? 'own' : cal.name.includes('@') ? 'a shared one' : cal.name} ${events.length}`);
    if (dry) continue;
    fs.mkdirSync(OUT, { recursive: true });
    const ics = ['BEGIN:VCALENDAR', 'PRODID:-//soul-dox-kit//fetch-google-calendar//EN', 'VERSION:2.0', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${cal.name}`, `X-WR-TIMEZONE:${zone}`, ...events, 'END:VCALENDAR', ''].join('\r\n');
    const file = path.join(OUT, `${safeName(cal.name)}.ics`), tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, ics);
    fs.renameSync(tmp, file);
  }
  console.log(`Google Calendar: ${total} events in ${calendars.length} calendars (${said.join(', ')})${dry ? '; nothing was saved (--dry)' : ', saved to _raw/google/calendar-live/'}`);
  if (!dry && !process.argv.includes('--no-read')) spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'google-calendar'], { stdio: 'inherit' });
})().catch((e) => { console.error(`Google Calendar: ${e.message}`); process.exit(1); });
