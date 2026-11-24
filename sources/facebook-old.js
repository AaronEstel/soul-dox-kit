// An older Facebook download in the HTML format (2018–2019: "Download your information" → HTML), for what a
// later JSON download no longer has. Folders are listed in config.facebookOld, each { dir (under _raw/), zone
// (the time zone its dates were written in: where the owner was when it was made) }:
//   posts/other_people's_posts_to_your_timeline.html   what friends wrote on the owner's timeline
//   likes_and_reactions/pages.html                     pages liked, with the day
//   posts/your_posts_1.html                            the owner's own posts; only those the current export lacks
//   photos_and_videos/album/*.html                     albums: each photo's caption and the comments under it
// Timeline: a "Facebook timeline" line a day (birthday wishes gathered into one count with their senders, anything
// else quoted), a "Facebook pages liked" line, a "Facebook posts (older download)" line for the owner's posts that
// the current JSON download (_raw/facebook/extracted/) no longer has (matched to it by the minute, or by text), and
// a "Facebook photo comments" line for what others wrote under the owner's photos. The owner's own comments there
// are in the current export (facebook-comments): they're read for the dump's threads but make no line here.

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
// The current JSON download's own posts, to leave out what it already has: their minutes and the start of their text
function current(ctx) {
  const dir = path.join(ctx.RAW, 'facebook', 'extracted', 'your_facebook_activity', 'posts');
  const minutes = new Set(), texts = new Set();
  if (!fs.existsSync(dir)) return null;
  for (const f of fs.readdirSync(dir).filter((f) => /^your_posts.*\.json$|^posts_on_other_pages/.test(f))) {
    let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
    for (const p of Array.isArray(j) ? j : Object.values(j).find(Array.isArray) || []) {
      if (p.timestamp) minutes.add(Math.floor(p.timestamp / 60));
      for (const d of p.data || []) if (typeof d.post === 'string') texts.add(key(Buffer.from(d.post, 'latin1').toString('utf8')));
    }
  }
  return { minutes, texts };
}
const key = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 40);
// The album pages: photo file -> { album, caption, page, comments: [{ who, text, date }] }
function albums(dir) {
  const out = new Map(), adir = path.join(dir, 'photos_and_videos', 'album');
  if (!fs.existsSync(adir)) return out;
  for (const f of fs.readdirSync(adir).filter((f) => f.endsWith('.html'))) {
    const s = fs.readFileSync(path.join(adir, f), 'utf8');
    const album = plain((s.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
    for (const b of s.split('<div class="pam _3-95 _2pi0 _2lej uiBoxWhite noborder">').slice(1)) {
      const src = (b.match(/<img src="(photos_and_videos\/[^"]+)"/) || [])[1];
      if (!src) continue;
      const comments = [...b.matchAll(/<span class="_3-8_ _2oao">([\s\S]*?)<\/span>([\s\S]*?)<\/div><div class="_67gx">([\s\S]*?)<\/div>/g)]
        .map((m) => ({ who: plain(m[1]), text: plain(m[2]), date: plain(m[3]) }));
      out.set(src, { album, caption: plain((b.match(/<\/a><div class="_3-95">([\s\S]*?)<\/div>/) || [])[1]), page: path.join(adir, f), date: plain((b.match(/class="_3-94 _2lem">([\s\S]*?)<\/div>/) || [])[1]), comments });
    }
  }
  return out;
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
  dump: { post: 'posts', own: 'posts', comment: 'thread' },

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

      const dir = path.join(ctx.RAW, f.dir), owner = ctx.config.owner.name;
      const names = [...(ctx.config.owner.displayNames || []), owner].sort((a, b) => b.length - a.length), isMe = (n) => names.includes(n);
      const photos = albums(dir), cur = current(ctx);
      const mine = path.join(dir, 'posts', 'your_posts_1.html');
      const raw = fs.existsSync(mine) ? fs.readFileSync(mine, 'utf8').split('<div class="pam _3-95 _2pi0 _2lej uiBoxWhite noborder">').slice(1) : [];
      for (const [i, e] of entries(mine).entries()) {
        const time = when(e.date, zone);
        if (!time) continue;
        const min = Math.floor(time / 60000);
        if (cur && ([min - 1, min, min + 1].some((m) => cur.minutes.has(m)) || (key(e.text).length > 8 && cur.texts.has(key(e.text))))) continue;
        const src = (raw[i].match(/<img src="(photos_and_videos\/[^"]+)"/) || [])[1];
        const photo = src && photos.get(src);
        const what = names.reduce((h, n) => (h === n || h.startsWith(`${n} `) ? h.slice(n.length) : h), e.head).trim().replace(/\.$/, '');
        const text = e.text.replace(/\s*Updated [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M$/, '') || photo?.caption || '';
        if (!text && !src && !e.links.length) continue;   // "posted on a timeline." with nothing kept of it
        yield {
          id: `own:${time}:${i}`, kind: 'own', time, author: owner, text, links: e.links,
          ...(src ? { attachments: [{ path: path.join(dir, src), type: 'photo' }] } : {}),
          data: { what, album: photo?.album || null }, ref: { file: ctx.rel(mine) },
        };
      }

      // comments under the owner's photos, a thread a photo
      for (const [src, p] of photos) {
        if (!p.comments.length) continue;
        const posted = when(p.date, zone);
        const thread = `Facebook: comments on ${owner}'s photo${p.caption ? ` "${cut(p.caption, 60)}"` : ''} (${p.album}${posted ? `, ${new Date(posted).toISOString().slice(0, 10)}` : ''})`;
        for (const [j, c] of p.comments.entries()) {
          const time = when(c.date, zone);
          if (!time) continue;
          const who = c.who || 'someone whose account is gone';
          yield {
            id: `comment:${src}:${j}`, kind: 'comment', time, thread, author: who, people: c.who && !isMe(c.who) ? [c.who] : [], text: c.text,
            data: { mine: isMe(c.who), who, photo: p.caption || null, album: p.album }, ref: { file: ctx.rel(p.page), locator: src },
          };
        }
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

    const own = records.filter((r) => r.kind === 'own').sort((a, b) => a.time - b.time);
    if (own.length) {
      const parts = [], bare = {};
      for (const r of own) {
        const photo = r.attachments?.length;
        if (photo && !r.text) { const k = r.data.album || 'an album'; bare[k] = (bare[k] || 0) + 1; continue; }
        const where = photo ? `photo${r.data.album ? ` in "${r.data.album}"` : ''}` : r.data.what.replace(/^(?:posted|updated his status|added a new photo)$/, '') || 'post';
        parts.push(`${where}: ${r.text ? `"${cut(r.text)}"` : r.links[0] || ''}`);
      }
      for (const [album, n] of Object.entries(bare)) parts.push(`${n > 1 ? `${n} photos` : 'a photo'} in "${album}"`);
      out.push({ label: 'Facebook posts (older download)', text: parts.join('; '), ref: { file: own[0].ref.file } });
    }

    const comments = records.filter((r) => r.kind === 'comment' && !r.data.mine).sort((a, b) => a.time - b.time);
    if (comments.length) {
      out.push({
        label: 'Facebook photo comments',
        text: comments.map((r) => `${r.data.who} on ${r.data.photo ? `"${cut(r.data.photo, 50)}"` : `a photo in "${r.data.album}"`}: "${cut(r.text, 120)}"`).join('; '),
        ref: { file: comments[0].ref.file },
      });
    }
    return out;
  },
};
