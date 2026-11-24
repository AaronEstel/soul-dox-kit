// An older Facebook download in the HTML format (2018–2019: "Download your information" → HTML), for what a
// later JSON download no longer has. Folders are listed in config.facebookOld, each { dir (under _raw/), zone
// (the time zone its dates were written in: where the owner was when it was made) }:
//   posts/other_people's_posts_to_your_timeline.html   what friends wrote on the owner's timeline
//   likes_and_reactions/pages.html                     pages liked, with the day
// Timeline: a "Facebook timeline" line a day (birthday wishes gathered into one count with their senders, anything
// else quoted) and a "Facebook pages liked" line. The owner's own posts, comments and reactions in the old download
// are left to the current export's plugins (most are in both; telling them apart needs matching by minute).

const fs = require('fs');
const path = require('path');

const folders = (ctx) => (ctx.config.facebookOld || []).filter((f) => f && f.dir && fs.existsSync(path.join(ctx.RAW, f.dir)));
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
// "Oct 2, 2018, 8:11 PM" as written in `zone` -> UTC ms
function when(s, zone) {
  const m = (s || '').match(/([A-Za-z]{3}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) (AM|PM)/);
  if (!m || MONTHS[m[1].toLowerCase()] == null) return null;
  const h = (+m[4] % 12) + (m[6] === 'PM' ? 12 : 0);
  const wall = Date.UTC(+m[3], MONTHS[m[1].toLowerCase()], +m[2], h, +m[5]);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(wall)).map((p) => [p.type, +p.value]));
  const shown = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return wall - (shown - wall);
}
const plain = (s) => (s || '').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ').trim();
// each entry of a page: its heading, its body and its date
function entries(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('<div class="pam _3-95 _2pi0 _2lej uiBoxWhite noborder">').slice(1).map((b) => {
    const head = plain((b.match(/class="_3-96 _2pio _2lek _2lel">([\s\S]*?)<\/div>/) || [])[1]);
    const body = (b.match(/class="_3-96 _2let">([\s\S]*?)<div class="_3-94 _2lem">/) || [])[1] || '';
    const date = plain((b.match(/class="_3-94 _2lem">([\s\S]*?)<\/div>/) || [])[1]);
    const links = [...body.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')).filter((u) => !/facebook\.com\/dyi\//.test(u));
    return { head, text: plain(body), date, links };
  });
}
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');
const cut = (t, max = 160) => { const one = t.replace(/\s+/g, ' '); return one.length <= max ? one : `${one.slice(0, max).replace(/\s+\S*$/, '')}…`; };
const WISH = /\b(?:birthday|b-?day|bday|born day)\b/i;

module.exports = {
  id: 'facebook-old',
  name: 'Facebook (an older download)',
  describe: 'an old Facebook download in HTML, in a folder under _raw/ listed in config.facebookOld ({ dir, zone })',
  folder: (ctx) => folders(ctx).map((f) => f.dir),
  family: 'facebook',
  detect: (ctx) => folders(ctx).length > 0,
  dedupe: 'label',
  dump: { post: 'posts' },

  *read(ctx) {
    for (const f of folders(ctx)) {
      const zone = f.zone || ctx.config.timezone;
      const wall = path.join(ctx.RAW, f.dir, 'posts', "other_people's_posts_to_your_timeline.html");
      for (const e of entries(wall)) {
        const time = when(e.date, zone);
        if (!time || !e.head) continue;
        const who = e.head.replace(/ (?:wrote on your timeline|added a new (?:photo|video) to .*|shared .* to your timeline|posted on your timeline)\.?$/i, '').trim();
        yield {
          id: `wall:${time}:${who}`, kind: 'post', time, author: who, people: [who],
          thread: `Facebook: ${who} wrote on ${ctx.config.owner.name}'s timeline`, text: e.text, links: e.links,
          data: { who, wish: WISH.test(e.text) && e.text.length < 200 }, ref: { file: ctx.rel(wall) },
        };
      }
      const pages = path.join(ctx.RAW, f.dir, 'likes_and_reactions', 'pages.html');
      for (const e of entries(pages)) {
        const time = when(e.date, zone);
        if (time && e.head) yield { id: `page:${e.head}:${time}`, kind: 'like', time, text: '', data: { page: e.head }, ref: { file: ctx.rel(pages) } };
      }
    }
  },

  lines(records) {
    const out = [];
    const wall = records.filter((r) => r.kind === 'post').sort((a, b) => a.time - b.time);
    if (wall.length) {
      const wishes = wall.filter((r) => r.data.wish), rest = wall.filter((r) => !r.data.wish);
      const parts = [
        ...(wishes.length ? [`birthday wishes from ${list([...new Set(wishes.map((r) => r.data.who))])}`] : []),
        ...rest.map((r) => `${r.data.who}: ${r.text ? `"${cut(r.text)}"` : 'shared something'}`),
      ];
      out.push({ label: 'Facebook timeline', text: parts.join('; '), ref: { file: wall[0].ref.file } });
    }
    const likes = records.filter((r) => r.kind === 'like').sort((a, b) => a.time - b.time);
    if (likes.length) out.push({ label: 'Facebook pages liked', text: list(likes.map((r) => r.data.page)), ref: { file: likes[0].ref.file } });
    return out;
  },
};
