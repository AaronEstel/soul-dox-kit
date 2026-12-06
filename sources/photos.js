// The owner's own photos and videos, from Immich, as scripts/parse-photos.js saves them in _raw/immich/photos.jsonl
// (run that, not run-source.js, after uploading, captioning or naming people). Timeline: one line a day with the
// counts, who is in them, where and which albums. source-dump.js prints a dozen captions a day at most: photos with
// named people, favorites, album photos and the best by taste score, spread over the day. The rest are marked
// detail, so the search index has them all but a rollup reads a sample.

const fs = require('fs');
const path = require('path');
const { localStamp, localMidnight } = require('../scripts/lib/local-time');

const file = (ctx) => path.join(ctx.RAW, 'immich', 'photos.jsonl');
const PER_DAY = 12;
const dayOf = (ms) => localStamp(ms).day;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// Immich gives a video's length in milliseconds here ("0:00:15.86" elsewhere)
const clock = (d) => {
  const s = typeof d === 'number' ? Math.round(d / 1000) : String(d).split(':').reduce((t, x) => t * 60 + parseFloat(x), 0) | 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
// photo and video: taken with a camera (old phones' and SD cards' files count); screenshot; image: saved or
// received, often a conversation's media that the message records already hold, so it's counted but not sampled
const kindOf = (a) => (a.screenshot ? 'screenshot' : a.saved || !(a.camera === true || /^old-devices/.test(a.source || '')) ? 'image' : a.type === 'video' ? 'video' : 'photo');
// Albums worth naming: the owner's own (Google Photos albums arrive as "google-photos/<name>"), not the folders an
// import filed things under ("google-drive/Pics/…", "deviantart/favorites", "twitter/tweets", "Discord: #…").
const IMPORT_ALBUM = /^(google-photos|google-drive|deviantart|discord|twitter|facebook|telegram|instagram|reddit|bluesky|openai|grok|gemini|tenor|training|outputs|Phone downloads|Soul Dox)(\/|$| )|^(Discord|Telegram): |^moto g|phone (gallery|camera)|J7 camera|^(Pics?|Archive|Untitled)$/i;
const CONVERSATION_ALBUM = /^(discord|twitter|facebook\/messenger|telegram|instagram\/messages|bluesky|openai|grok|tenor)\/|^Discord: |^Gemini$|Messenger images/i;
const albumName = (x) => (/^google-photos\/[^/]+$/.test(x) ? x.slice(14) : IMPORT_ALBUM.test(x) ? null : x);
const LABEL ={ photo: 'photo', video: 'video', screenshot: 'screenshot', image: 'other image' };
const worth = (a) => (a.people.length ? 4 : 0) + (a.favorite ? 4 : 0) + (a.albums.length ? 2 : 0) + (a.taste || 0) + (a.caption ? 1 : 0) - (a.screenshot ? 3 : 0);

// The day's sample: the best few, but one per hour until each hour has had a turn, then one per ten minutes, so a
// burst of near-identical shots doesn't fill it.
function sample(day) {
  if (day.length <= PER_DAY) return new Set(day.map((a) => a.id));
  const ranked = [...day].sort((x, y) => worth(y) - worth(x) || x.time - y.time);
  const keep = new Set();
  for (const slot of [3600e3, 600e3, 0]) {
    const taken = new Set([...day].filter((a) => keep.has(a.id)).map((a) => slot && Math.floor(a.time / slot)));
    for (const a of ranked) {
      if (keep.size >= PER_DAY) break;
      const s = slot && Math.floor(a.time / slot);
      if (keep.has(a.id) || (slot && taken.has(s))) continue;
      keep.add(a.id); taken.add(s);
    }
  }
  return keep;
}
// the gist of a caption: its first two sentences (the rest describes the background)
const gist = (c) => {
  const s = c.trim().split(/(?<=[.!?]["'”’)\]]*)\s+(?=[A-Z"“(])/).slice(0, 2).join(' ');
  return s.length > 320 ? `${s.slice(0, 317).replace(/\s+\S*$/, '')}…` : s;
};

// When a picture was taken. A camera writes the time on its own clock, and many (older phones, every plain camera)
// don't say which zone that clock is in. Immich then reads the clock time as if it were UTC, so a photo taken at
// 6:36 PM in Indiana comes out as 2:36 PM, and one taken at 2 AM lands on the day before. Such a picture shows
// here as a clock time equal to its UTC time; when it came from a camera (it names its make, or its file name
// carries the same clock time), the clock time is taken as the owner's wall clock where they were living.
// A file with no camera time of its own (a screenshot, a saved image) is dated by the file, which is a true moment,
// and is left alone; so are Pixel "PXL_" names, which are written in UTC.
// config.photos.clocks then corrects cameras whose clock was simply wrong:
//   [{ device: 'Canon EOS DIGITAL REBEL', hours: -12, from: '2006-01-01', to: '2006-12-31' }]
const NAME_TIME = /(?:^|\D)((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})[-_ T.]?(\d{2})[-_.:]?(\d{2})[-_.:]?(\d{2})(?:\D|$)/;
function taken(a, clocks) {
  let ms = a.time;
  const wall = a.local ? Date.parse(`${a.local}:00Z`) : NaN;
  if (Number.isFinite(wall) && Math.abs(wall - a.time) < 120e3 && a.zone == null && !/^PXL_/.test(a.name || '')) {
    const n = (a.name || '').match(NAME_TIME);
    const named = n && Math.abs(Date.UTC(+n[1], +n[2] - 1, +n[3], +n[4], +n[5]) - wall) < 120e3;
    if (a.device || named) {
      // the wall-clock minute on the owner's clock that day, keeping the seconds
      const [h, m] = a.local.slice(11).split(':').map(Number);
      ms = localMidnight(a.local.slice(0, 10)) + h * 3600e3 + m * 60e3 + (a.time % 60e3);
    }
  }
  for (const c of clocks) {
    const day = new Date(ms).toISOString().slice(0, 10);
    if (c.device && (a.device || '').includes(c.device) && (!c.from || day >= c.from) && (!c.to || day <= c.to)) ms += (c.hours || 0) * 3600e3;
  }
  return ms;
}

module.exports = {
  id: 'photos',
  name: 'Photos',
  describe: 'Immich (the server in IMMICH_URL); run scripts/parse-photos.js',
  folder: 'immich',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'label',
  keep: false,                         // the export mirrors the photo library as it is now: a merged duplicate or a trashed photo leaves the timeline too
  dump: 'posts',
  maskDump: true,   // captions transcribe screens and labels; immich-redact-captions.js cleans them, this is a backstop

  *read(ctx) {
    // the owner and Immich's "AI <name>" people (faces in generated images) aren't company worth listing
    const owner = (ctx.config.owner && ctx.config.owner.name) || '';
    const person = (n) => n.trim() && n.trim() !== owner && !/^AI /.test(n);
    const saved = ((ctx.config.photos && ctx.config.photos.savedAlbums) || []).map((s) => (s instanceof RegExp ? s : new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')));
    const spans = (ctx.config.photos && ctx.config.photos.albumSpans) || {};   // album -> [first day, last day]
    const savedAlbum = (x) => saved.some((re) => re.test(x.replace(/^google-photos\//, '')));
    const all = fs.readFileSync(file(ctx), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((a) => Number.isFinite(a.time));
    for (const a of all) a.time = taken(a, (ctx.config.photos && ctx.config.photos.clocks) || []);
    // the same shot uploaded twice (from Google Photos and again from the phone or card) has the same time to the
    // second: keep one, with what both copies know
    const seen = new Map();
    const unique = all.filter((a) => {
      const k = `${a.type}:${Math.floor(a.time / 1000)}`, first = seen.get(k);
      if (!first) return seen.set(k, a), true;
      for (const f of ['people', 'albums']) first[f] = [...new Set([...first[f], ...a[f]])];
      for (const f of ['caption', 'taste', 'source', 'place']) first[f] = first[f] || a[f];
      first.camera = first.camera || a.camera; first.screenshot = first.screenshot && a.screenshot;
      return false;
    });
    const byDay = new Map();
    for (const a of unique) {
      // saved art keeps its artist's camera EXIF; the import album or description says where it came from
      // (and so do the owner's albums of saved art, config.photos.savedAlbums, unless someone in them is named)
      if (a.albums.some((x) => /^deviantart\//.test(x) || (!a.people.length && savedAlbum(x))) || /^DeviantArt fav/.test(a.caption || '')) a.saved = true;
      // A device's import album gives its years ("HTC phone gallery (2015–2017)"). A photo dated before them is an
      // older picture kept on that phone (copied from an earlier phone, or someone else's); one dated after carries
      // the date it was copied off, so it has no day.
      // config.photos.albumSpans gives exact dates where the name's years are only roughly right
      const day = localStamp(a.time).day;
      const span = a.albums.map((x) => {
        const set = spans[x] || spans[x.replace(/^google-photos\//, '')];
        if (set) return [x, set[0], set[1]];
        const m = x.match(/\((?:[A-Z][a-z]{2} )?(\d{4})\s*[–-]\s*(?:[A-Z][a-z]{2} )?(\d{4})\)/);
        return m && IMPORT_ALBUM.test(x) ? [x, `${m[1]}-01-01`, `${m[2]}-12-31`] : null;
      }).find(Boolean);
      if (span && day > span[2]) continue;
      a.older = span && day < span[1] ? span[0] : null;
      // a saved image filed under a conversation is that conversation's media, which the message records hold
      if (kindOf(a) === 'image' && a.albums.some((x) => CONVERSATION_ALBUM.test(x))) continue;
      a.people = a.people.filter(person).map((n) => n.trim());
      a.albums = [...new Set(a.albums.map(albumName).filter(Boolean))];
      (byDay.get(dayOf(a.time)) || byDay.set(dayOf(a.time), []).get(dayOf(a.time))).push(a);
    }
    const ref = { file: ctx.rel(file(ctx)) };
    for (const day of byDay.values()) {
      const keep = sample(day.filter((a) => kindOf(a) !== 'image'));
      for (const a of day) {
        const kind = kindOf(a);
        const about = [
          a.people.length && `with ${a.people.join(', ')}`, a.place, a.albums.length && `album ${a.albums.map((x) => `"${x}"`).join(', ')}`,
          a.duration && clock(a.duration), a.favorite && 'favorite', a.taste && `taste ${a.taste}`,
          a.older ? `an older picture kept in "${a.older}"` : a.source && `from ${a.source.replace(/^old-devices\/?/, 'old phone ').trim()}`,
        ].filter(Boolean).join(' · ');
        yield {
          id: a.id, kind, time: a.time, thread: LABEL[kind][0].toUpperCase() + LABEL[kind].slice(1), people: a.people,
          text: [about, a.caption ? gist(a.caption) : '(no caption)'].filter(Boolean).join(': '),
          data: a, ref: { ...ref, locator: `asset ${a.id}` }, ...(keep.has(a.id) ? {} : { detail: true }),
        };
      }
    }
  },

  lines(records, ctx) {
    // a day with only saved or received images (often files dated by when they were copied) gets no line
    if (records.every((r) => r.kind === 'image')) return [];
    const counts = Object.keys(LABEL).map((k) => [k, records.filter((r) => r.kind === k).length]).filter(([, c]) => c).map(([k, c]) => plural(c, LABEL[k]));
    const tally = (get) => {
      const m = new Map();
      for (const r of records) for (const v of get(r.data)) m.set(v, (m.get(v) || 0) + 1);
      return [...m].sort((x, y) => y[1] - x[1]).map(([v]) => v);
    };
    const people = tally((a) => a.people), places = tally((a) => (a.place ? [a.place.split(', ')[0]] : [])), albums = tally((a) => (/^(photo|video)$/.test(kindOf(a)) ? a.albums : []));   // saved art's albums say when it was saved, not what happened
    const more = (list, max) => list.slice(0, max).join(', ') + (list.length > max ? ` (+${list.length - max})` : '');
    const older = tally((a) => (a.older ? [a.older] : []));
    const nOlder = records.filter((r) => r.data.older).length;
    const kept = !older.length ? '' : nOlder === records.length ? ` (older picture${nOlder > 1 ? 's' : ''} kept in "${older[0]}")` : ` (${nOlder} of them older pictures kept in "${older[0]}")`;
    const parts = [counts.join(', ') + kept];
    if (people.length) parts.push(`with ${more(people, 6)}`);
    if (places.length) parts.push(`in ${more(places, 3)}`);
    if (albums.length) parts.push(`album ${more(albums.map((x) => `"${x}"`), 3)}`);
    const src = ctx.rel(file(ctx));
    // A re-run (more captions, newly named faces) refreshes the counts, people and albums, keeping what a rollup
    // wrote after them: the parts that aren't this line's own ("with …", "in …", "album …").
    const replaces = (old) => {
      const m = old.match(/^- \*\*Photos\*\*: (.*) — \*Source: [^*]+\*$/);
      if (!m) return false;
      const summary = m[1].split(' — ').slice(1).filter((x, i, all) => !/^(with|in|album) /.test(x) || all.slice(0, i).some((y) => !/^(with|in|album) /.test(y)));
      return `- **Photos**: ${[...parts, ...summary].join(' — ')} — *Source: ${src}*`;
    };
    return [{ label: 'Photos', text: parts.join(' — '), ref: { file: src }, replaces }];
  },
};
