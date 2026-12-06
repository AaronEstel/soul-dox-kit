// The holidays and observances that fall on a day, worked out from the calendar's rules: United States ones (the
// kit's first owner lives there), the larger religious and cultural ones that move with other calendars, the
// yearly meteor showers, and whatever config.context.dates adds:
//   context: { dates: [{ on: '09-26', name: 'Petrov Day', from: 2016, to: 2030 }], holidays: false (to leave the built-in ones out) }
// Birthdays and anniversaries that are in the owner's calendar already show as calendar lines; these are the days
// nobody writes down.

const config = require('./config');

const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const iso = (date) => date.toISOString().slice(0, 10);
// the nth weekday (0 = Sunday) of a month; n = -1 for the last
function nth(y, m, weekday, n) {
  if (n > 0) { const first = utc(y, m, 1).getUTCDay(); return utc(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7); }
  const last = utc(y, m + 1, 0); return utc(y, m, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
}
const plus = (date, n) => new Date(date.getTime() + n * 864e5);
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(y, month, day);
}

// Days kept by other calendars, found by asking what date each day of the year is in that calendar
const OTHER = [
  ['hebrew', 'Tishri', 1, 'Rosh Hashanah'], ['hebrew', 'Tishri', 10, 'Yom Kippur'], ['hebrew', 'Kislev', 25, 'Hanukkah begins'],
  ['hebrew', 'Nisan', 15, 'Passover begins'], ['chinese', '1', 1, 'Lunar New Year'],
  ['islamic-umalqura', 'Ramadan', 1, 'Ramadan begins'], ['islamic-umalqura', 'Shawwal', 1, 'Eid al-Fitr'],
];
const formats = new Map();
function inCalendar(calendar, date) {
  if (!formats.has(calendar)) formats.set(calendar, new Intl.DateTimeFormat('en-u-ca-' + calendar, { timeZone: 'UTC', month: calendar === 'chinese' ? 'numeric' : 'long', day: 'numeric' }));
  const p = Object.fromEntries(formats.get(calendar).formatToParts(date).map((x) => [x.type, x.value]));
  return { month: p.month, day: Number(p.day) };
}

const years = new Map();
// year -> Map(day -> [names])
function yearOf(y) {
  if (years.has(y)) return years.get(y);
  const out = new Map();
  const add = (date, name) => { const k = typeof date === 'string' ? date : iso(date); (out.get(k) || out.set(k, []).get(k)).push(name); };
  const fixed = (m, d, name) => add(utc(y, m, d), name);
  if ((config.context || {}).holidays !== false) {
    fixed(1, 1, "New Year's Day"); fixed(2, 2, 'Groundhog Day'); fixed(2, 14, "Valentine's Day"); fixed(3, 17, "St. Patrick's Day");
    fixed(4, 1, "April Fools' Day"); fixed(4, 22, 'Earth Day'); fixed(7, 4, 'Independence Day'); fixed(10, 31, 'Halloween');
    fixed(11, 11, 'Veterans Day'); fixed(12, 24, 'Christmas Eve'); fixed(12, 25, 'Christmas'); fixed(12, 31, "New Year's Eve");
    if (y >= 2021) fixed(6, 19, 'Juneteenth');
    if (y >= 1986) add(nth(y, 1, 1, 3), 'Martin Luther King Jr. Day');
    add(nth(y, 2, 1, 3), "Presidents' Day");
    add(nth(y, 5, 0, 2), "Mother's Day"); add(nth(y, 5, 1, -1), 'Memorial Day'); add(nth(y, 6, 0, 3), "Father's Day");
    add(nth(y, 9, 1, 1), 'Labor Day'); add(nth(y, 10, 1, 2), "Columbus Day / Indigenous Peoples' Day");
    const thanksgiving = nth(y, 11, 4, 4);
    add(thanksgiving, 'Thanksgiving'); add(plus(thanksgiving, 1), 'Black Friday');
    if (y % 2 === 0) add(plus(nth(y, 11, 1, 1), 1), y % 4 === 0 ? 'Election Day (presidential)' : 'Election Day (midterm)');
    const e = easter(y);
    add(e, 'Easter'); add(plus(e, -2), 'Good Friday'); add(plus(e, -47), 'Mardi Gras');
    for (let date = utc(y, 1, 1); date.getUTCFullYear() === y; date = plus(date, 1)) {
      for (const [calendar, month, day, name] of OTHER) {
        const c = inCalendar(calendar, date);
        if (c.month === month && c.day === day) add(date, name);
      }
    }
    // peak nights, give or take one
    for (const [m, d, name] of [[1, 3, 'Quadrantids'], [4, 22, 'Lyrids'], [5, 6, 'Eta Aquariids'], [8, 12, 'Perseids'], [10, 21, 'Orionids'], [11, 17, 'Leonids'], [12, 14, 'Geminids']]) fixed(m, d, `${name} meteor shower peaks`);
  }
  for (const x of (config.context || {}).dates || []) {
    if (!/^\d\d-\d\d$/.test(x.on || '') || (x.from && y < x.from) || (x.to && y > x.to)) continue;
    add(`${y}-${x.on}`, x.name);
  }
  years.set(y, out);
  return out;
}

// 'YYYY-MM-DD' -> the names of what falls on it
const holidays = (day) => yearOf(Number(day.slice(0, 4))).get(day) || [];

module.exports = { holidays, easter };
