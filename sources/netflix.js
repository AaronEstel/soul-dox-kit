// Netflix, from either of two downloads under _raw/netflix/:
//   the personal-information export (Account → Security → Download your personal information), unzipped: its
//     CONTENT_INTERACTION/ folder has every profile's ViewingActivity.csv (start time, how long, device), Ratings.csv,
//     SearchHistory.csv and MyList.csv. Looked for in _raw/netflix/, _raw/netflix/extracted/ and one folder below
//     either (the zip's top folder is the account's number: unzip into extracted/ and move its contents up, so
//     that citations don't carry it)
//   NetflixViewingHistory.csv (netflix.com/viewingactivity → Download all): one profile's titles and dates. Read
//     alone when there's no export, and beside one for the rows the export has no view of within two days
// Timeline, a line a day each, episodes grouped by show ("Show ×3"):
//   **Netflix**                     what the owner's profile watched, with the time watched when the export gives it
//   **Netflix (Kids)**              another profile's (config.netflix.skipProfiles leaves profiles out)
//   **Netflix (rated)**, **Netflix (searched)**, **Netflix (added to My List)**, with the profile when it isn't the owner's
// The owner's profile is config.netflix.profile, else the one named like config.owner.name, else the most watched.
// Trailers, previews and anything played under a minute are left out.

const fs = require('fs');
const path = require('path');

const base = (ctx) => path.join(ctx.RAW, 'netflix');
const oldFile = (ctx) => path.join(base(ctx), 'NetflixViewingHistory.csv');
// the export's CONTENT_INTERACTION folder, wherever it was unzipped
function exportDir(ctx) {
  const tops = [base(ctx), path.join(base(ctx), 'extracted')].filter((d) => fs.existsSync(d));
  const dirs = tops.flatMap((d) => [d, ...fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name))]);
  return dirs.map((d) => path.join(d, 'CONTENT_INTERACTION')).find((d) => fs.existsSync(path.join(d, 'ViewingActivity.csv'))) || null;
}

// one CSV line -> its fields (quoted fields may hold commas and doubled quotes)
function fields(l) {
  const out = []; let c = '', q = false;
  for (let i = 0; i < l.length; i++) {
    const ch = l[i];
    if (q) { if (ch === '"' && l[i + 1] === '"') { c += '"'; i++; } else if (ch === '"') q = false; else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(c); c = ''; }
    else c += ch;
  }
  out.push(c);
  return out;
}
function table(file) {
  if (!fs.existsSync(file)) return [];
  const rows = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const head = fields(rows[0] || '');
  return rows.slice(1).map((l, i) => { const f = fields(l); return { ...Object.fromEntries(head.map((k, j) => [k, (f[j] || '').trim()])), row: i + 2 }; });
}

// "5/23/26" -> "2026-05-23"
const dayOf = (s) => { const [m, d, y] = s.trim().split('/').map(Number); return `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
const utc = (s) => Date.parse(`${s.replace(' ', 'T')}Z`);
// a clock time in a zone -> UTC ms
function zoned(s, zone) {
  const guess = utc(s);
  if (!Number.isFinite(guess)) return NaN;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  return guess - (Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - guess);
}
const secsOf = (s) => { const [h, m, x] = s.split(':').map(Number); return h * 3600 + m * 60 + x; };
const plain = (t) => t.replace(/\s*\(Episode \d+\)\s*$/, '').trim();
// the show a title belongs to: what comes before ": Season 2…", else all but the last ": part"
const MARK = /:\s*(Season|Book|Series|Part|Episode|Volume|Chapter|Collection|Limited Series)\s+\w/i;
function series(title) {
  const m = title.match(MARK);
  if (m) return title.slice(0, m.index).trim();
  const parts = title.split(':');
  return parts.length >= 3 ? parts.slice(0, -1).join(':').trim() : parts.length === 2 ? parts[0].trim() : title.trim();
}
// the export writes "Show: Season 1: Episode (Episode 3)" where the site's file writes "Show: Episode": alike by show and last part
const loose = (t) => { const p = plain(t).split(':').map((s) => s.trim().toLowerCase()); return `${p[0]}|${p.at(-1)}`; };
const fmt = (secs) => { const m = Math.round(secs / 60); return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`; };

module.exports = {
  id: 'netflix',
  name: 'Netflix',
  describe: 'Account → Security → Download your personal information, unzipped into _raw/netflix/extracted/; or netflix.com/viewingactivity → Download all, saved as _raw/netflix/NetflixViewingHistory.csv',
  folder: 'netflix',
  detect: (ctx) => fs.existsSync(oldFile(ctx)) || Boolean(exportDir(ctx)),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    // the export repeats some rows exactly
    const ids = new Set();
    for (const r of this.rows(ctx)) { if (ids.has(r.id)) continue; ids.add(r.id); yield r; }
  },

  *rows(ctx) {
    const dir = exportDir(ctx), cfg = ctx.config.netflix || {};
    const skip = new Set(cfg.skipProfiles || []);
    const views = dir ? table(path.join(dir, 'ViewingActivity.csv')).filter((r) => !r['Supplemental Video Type'] && r['Start Time']) : [];
    const count = new Map();
    for (const v of views) count.set(v['Profile Name'], (count.get(v['Profile Name']) || 0) + 1);
    const ownerName = (ctx.config.owner || {}).name || '';
    const owner = cfg.profile || (count.has(ownerName) ? ownerName : [...count].sort((a, b) => b[1] - a[1]).map(([p]) => p)[0]) || '';
    const who = (p) => (p === owner ? '' : p);
    // another profile's records have kinds of their own ("other-watch"), which lib/day-stats.js leaves out of when the owner was up
    const kind = (k, p) => (p === owner ? k : `other-${k}`);

    const nameless = (t) => !t.trim() || /^\s*:/.test(t) || /^unknown title/i.test(t.trim());
    // the site's own file: the rows the export shows no view of within two days (all of them when there's no export);
    // its own nameless rows (": Episode 4") only where the export has no nameless view of the owner's near that day
    const site = [];
    if (fs.existsSync(oldFile(ctx))) {
      const blanks = views.filter((v) => nameless(v.Title) && v['Profile Name'] === owner).map((v) => utc(v['Start Time']));
      const seen = new Map();
      for (const v of views) { const k = loose(v.Title); (seen.get(k) || seen.set(k, []).get(k)).push(utc(v['Start Time'])); }
      for (const r of table(oldFile(ctx))) {
        if (!r.Title || !r.Date) continue;
        const day = dayOf(r.Date), noon = Date.parse(`${day}T12:00:00Z`);
        if (nameless(r.Title)) {
          if (!blanks.some((t) => Math.abs(t - noon) < 48 * 3600e3)) site.push({ ...r, day, noon, blank: true });
          continue;
        }
        if (!(seen.get(loose(r.Title)) || []).some((t) => Math.abs(t - noon) < 48 * 3600e3)) site.push({ ...r, day, noon });
      }
    }

    if (dir) {
      const F = (name) => ctx.rel(path.join(dir, name));
      // a title Netflix no longer has comes out empty, as " :  2: Episode 18" or as "Unknown Title". On the owner's
      // profile the site's file may still name it (its rows for that day stand instead); otherwise it is "an untitled
      // series", since the watching happened
      // the Kids profile repeats some of the owner's own early viewing, row for row
      const own = new Set(views.filter((v) => v['Profile Name'] === owner).map((v) => `${v['Start Time']}|${v.Title}`));
      for (const v of views) {
        const profile = v['Profile Name'], secs = secsOf(v.Duration || '0:0:0');
        if (skip.has(profile) || secs < 60) continue;
        if (profile !== owner && own.has(`${v['Start Time']}|${v.Title}`)) continue;
        const blank = nameless(v.Title), at = utc(v['Start Time']);
        if (blank && profile === owner && site.some((r) => !r.blank && Math.abs(r.noon - at) < 36 * 3600e3)) continue;
        const title = blank ? 'an untitled series' : plain(v.Title);
        yield { id: `view:${profile}:${v['Start Time']}:${title}`, kind: kind('watch', profile), time: utc(v['Start Time']), text: title, data: { series: blank ? title : series(title), secs, who: who(profile), device: v['Device Type'] || '' }, ref: { file: F('ViewingActivity.csv'), locator: `row ${v.row}` } };
      }
      for (const r of table(path.join(dir, 'Ratings.csv'))) {
        const profile = r['Profile Name'], star = r['Rating Type'] === 'star';
        // through 2011 the column is Pacific time: those ratings sit 7 or 8 hours before the viewing they follow, later ones on it
        const time = r['Event Utc Ts'] < '2012' ? zoned(r['Event Utc Ts'], 'America/Los_Angeles') : utc(r['Event Utc Ts']);
        if (skip.has(profile) || !Number.isFinite(time) || !r['Title Name']) continue;
        // a star value below 1 came in bulk from the old site's lists: taken as its "Not Interested" button
        const mark = star ? (+r['Star Value'] >= 1 ? `${r['Star Value']}★` : 'not interested') : { 1: 'thumbs down', 2: 'thumbs up', 3: 'two thumbs up' }[r['Thumbs Value']] || '';
        if (mark) yield { id: `rating:${profile}:${r['Event Utc Ts']}:${r['Title Name']}`, kind: kind('rating', profile), time, text: r['Title Name'], data: { mark, who: who(profile) }, ref: { file: F('Ratings.csv'), locator: `row ${r.row}` } };
      }
      for (const r of table(path.join(dir, 'SearchHistory.csv'))) {
        const profile = r['Profile Name'], time = utc(r['Utc Timestamp']);
        if (skip.has(profile) || !Number.isFinite(time)) continue;
        yield { id: `search:${profile}:${r['Utc Timestamp']}:${r.row}`, kind: kind('search', profile), time, text: r['Query Typed'] || '', data: { found: r['Displayed Name'] || '', action: r.Action || '', who: who(profile) }, ref: { file: F('SearchHistory.csv'), locator: `row ${r.row}` } };
      }
      for (const r of table(path.join(dir, 'MyList.csv'))) {
        const profile = r['Profile Name'];
        if (skip.has(profile) || !/^\d{4}-\d\d-\d\d$/.test(r['Utc Title Add Date'] || '') || !r['Title Name']) continue;
        yield { id: `list:${profile}:${r['Utc Title Add Date']}:${r['Title Name']}`, kind: kind('list', profile), day: r['Utc Title Add Date'], text: r['Title Name'], data: { who: who(profile) }, ref: { file: F('MyList.csv'), locator: `row ${r.row}` } };
      }
    }

    const ref = { file: ctx.rel(oldFile(ctx)) };
    for (const r of site) yield { id: dir ? `site:${r.day}:${r.Title}` : `view:${r.row - 2}`, kind: 'watch', day: r.day, text: r.blank ? 'an untitled series' : r.Title, data: { series: r.blank ? 'an untitled series' : series(r.Title), who: '' }, ref: { ...ref, locator: `row ${r.row}` } };
  },

  lines(records) {
    const out = [];
    const people = [...new Set(records.map((r) => r.data.who || ''))].sort();
    const label = (who, what) => `Netflix${who || what ? ` (${[who, what].filter(Boolean).join(', ')})` : ''}`;
    const first = (rs) => { const t = rs.map((r) => r.time).filter(Number.isFinite); return t.length ? { time: Math.min(...t) } : {}; };
    const uniq = (a) => [...new Set(a)];
    for (const who of people) {
      const mine = records.filter((r) => (r.data.who || '') === who);
      const watched = mine.filter((r) => r.kind.endsWith('watch'));
      if (watched.length) {
        // a title watched in two sittings counts once
        const by = new Map();
        for (const t of uniq(watched.map((r) => r.text))) { const s = watched.find((r) => r.text === t).data.series; by.set(s, (by.get(s) || 0) + 1); }
        const shows = [...by].sort((a, b) => b[1] - a[1]).map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
        const secs = watched.reduce((n, r) => n + (r.data.secs || 0), 0);
        out.push({ ...first(watched), label: label(who, ''), text: `${shows.join(', ')}${secs ? ` (${fmt(secs)})` : ''}`, ref: { file: watched[0].ref.file } });
      }
      const rated = mine.filter((r) => r.kind.endsWith('rating'));
      if (rated.length) {
        const real = rated.filter((r) => r.data.mark !== 'not interested').sort((a, b) => a.time - b.time), passed = rated.length - real.length;
        const text = [real.slice(0, 12).map((r) => `${r.text} ${r.data.mark}`).join(', ') + (real.length > 12 ? ` (+${real.length - 12} more)` : ''), passed ? `${passed} marked not interested` : ''].filter(Boolean).join('; ');
        out.push({ ...first(rated), label: label(who, 'rated'), text, ref: { file: rated[0].ref.file } });
      }
      const searched = mine.filter((r) => r.kind.endsWith('search'));
      if (searched.length) {
        // what was picked from the results; a search that picked nothing shows as its longest typing
        const picked = uniq(searched.filter((r) => r.data.found && r.data.action !== 'supplemental-play').map((r) => r.data.found));
        const typed = uniq(searched.map((r) => r.text).filter(Boolean)).filter((q, _, all) => !all.some((o) => o !== q && o.startsWith(q)));
        out.push({ ...first(searched), label: label(who, 'searched'), text: picked.length ? picked.join(', ') : typed.map((q) => `"${q}"`).join(', '), ref: { file: searched[0].ref.file } });
      }
      const listed = mine.filter((r) => r.kind.endsWith('list'));
      if (listed.length) out.push({ label: label(who, 'added to My List'), text: uniq(listed.map((r) => r.text)).join(', '), ref: { file: listed[0].ref.file } });
    }
    return out;
  },
};
