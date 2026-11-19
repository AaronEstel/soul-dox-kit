// The archive's own viewer (ui/): what the owner read, searched for, commented on and answered there, from the
// log the viewer keeps in _raw/viewer/activity.jsonl. An evening spent rereading a year, or a correction left on a
// day, is part of the record too. One line per day:
//   **Archive viewer** (41 actions): read 18 days of June 2019 and 3 dossiers; searched "lighthouse"; left 2 comments
// Only the owner's actions count: the login named in config.viewer.user, else the one matching the owner's name,
// else the only one there is. Other readers' activity stays in the log and out of the timeline.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'viewer', 'activity.jsonl');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (ym) => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');
const capped = (xs, max, more = (n) => `${n} more`) => (xs.length > max ? [...xs.slice(0, max), more(xs.length - max)] : xs);

function ownerLogin(ctx, users) {
  const set = (ctx.config.viewer || {}).user;
  if (set) return String(set).toLowerCase();
  const first = String(ctx.config.owner.name || '').split(/\s+/)[0].toLowerCase();
  return users.find((u) => u === first) || (users.length === 1 ? users[0] : users.includes('me') ? 'me' : null);
}

// "p/jane-doe" -> "Jane Doe", from the dossier's title when it has one
function personName(ctx, slug) {
  try { const m = fs.readFileSync(path.join(ctx.DATA, 'people', `${slug}.md`), 'utf8').match(/^# (.+)$/m); if (m) return m[1].replace(/\s*\(.*\)\s*$/, '').trim(); } catch { /* no dossier */ }
  return slug.split('-').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

// What a day's page reads come to: "18 days of June 2019, June 2019's summary, the dossiers of Jane Doe and Sam Lee"
function reading(ctx, pages) {
  const days = new Map(), months = [], years = [], people = [];
  let other = 0;
  for (const p of new Set(pages)) {
    let m;
    if ((m = p.match(/^d\/(\d{4}-\d{2})-\d{2}$/))) days.set(m[1], (days.get(m[1]) || 0) + 1);
    else if ((m = p.match(/^m\/(\d{4}-\d{2})$/))) months.push(m[1]);
    else if ((m = p.match(/^y\/(\d{4})$/))) years.push(m[1]);
    else if ((m = p.match(/^p\/(.+)$/))) people.push(personName(ctx, m[1]));
    else other++;
  }
  const parts = [];
  const byMonth = [...days].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  if (byMonth.length) parts.push(list(capped(byMonth.map(([ym, n], i) => (i ? `${n} of ${monthName(ym)}` : `${plural(n, 'day')} of ${monthName(ym)}`)), 4, (n) => `days in ${n} other month${n === 1 ? "" : "s"}`)));
  if (months.length) parts.push(`the ${list(capped(months.sort().map(monthName), 4))} ${months.length === 1 ? 'summary' : 'summaries'}`);
  if (years.length) parts.push(`the ${list(capped(years.sort(), 4))} ${years.length === 1 ? 'summary' : 'summaries'}`);
  if (people.length) parts.push(`the ${people.length === 1 ? 'dossier' : 'dossiers'} of ${list(capped(people.sort(), 4))}`);
  if (other) parts.push(plural(other, 'other page'));
  return parts.join('; ');
}

const countOf = (line) => Number((line.match(/\((\d+) actions?\)/) || [])[1]) || 0;

module.exports = {
  id: 'viewer',
  name: 'Archive viewer',
  describe: 'kept by the viewer itself (ui/) in _raw/viewer/activity.jsonl: nothing to request',
  folder: 'viewer',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const rows = fs.readFileSync(file(ctx), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && r.at && r.kind);
    const owner = ownerLogin(ctx, [...new Set(rows.map((r) => String(r.user || 'me').toLowerCase()))]);
    const ref = { file: ctx.rel(file(ctx)) };
    let i = 0;
    for (const r of rows) {
      i++;
      if (String(r.user || 'me').toLowerCase() !== owner) continue;
      const time = Date.parse(r.at);
      if (!Number.isFinite(time)) continue;
      const text = r.kind === 'read' ? r.page : r.kind === 'search' ? r.q : r.kind === 'comment' ? r.text : r.kind === 'upkeep' ? `${r.action} ${r.id}` : r.kind === 'tag' || r.kind === 'untag' ? r.tag : '';
      yield { id: `${i}`, kind: r.kind, time, text: text || '', data: { page: r.page || null, n: r.n || 0, id: r.id || null, action: r.action || null }, ref };
    }
  },

  lines(records, ctx) {
    const of = (kind) => records.filter((r) => r.kind === kind);
    const parts = [];
    const reads = reading(ctx, of('read').map((r) => r.text));
    if (reads) parts.push(`read ${reads}`);
    const searches = [...new Set(of('search').map((r) => r.text))];
    if (searches.length) parts.push(`searched ${capped(searches.map((q) => `"${q}"`), 8).join(', ')}`);
    if (of('comment').length) parts.push(`left ${plural(of('comment').length, 'comment')}`);
    if (of('answer').length) parts.push(`answered ${plural(of('answer').length, 'question')}`);
    const untagged = of('untag').reduce((n, r) => n + (r.data.n || 1), 0), tagged = of('tag').reduce((n, r) => n + (r.data.n || 1), 0);
    if (untagged) parts.push(`removed a tag from ${plural(untagged, 'photo')}`);
    if (tagged) parts.push(`tagged ${plural(tagged, 'photo')}`);
    const exportsNamed = (action) => [...new Set(of('upkeep').filter((r) => r.data.action === action).map((r) => r.data.id))];
    if (exportsNamed('requested').length) parts.push(`marked ${list(exportsNamed('requested'))} as requested`);
    if (exportsNamed('arrived').length) parts.push(`marked ${list(exportsNamed('arrived'))} as arrived`);
    if (!parts.length) return [];
    const n = records.length;
    // the line grows through the day: a later run that saw more replaces it
    return [{ label: 'Archive viewer', aside: plural(n, 'action'), text: parts.join('; '), time: Math.min(...records.map((r) => r.time)), ref: records[0].ref, replaces: (old) => n > countOf(old) }];
  },
};
