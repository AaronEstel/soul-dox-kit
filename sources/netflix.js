// Netflix viewing history (netflix.com/viewingactivity → Download all) as _raw/netflix/NetflixViewingHistory.csv:
// a title and a date per view. The timeline gets one line a day, episodes grouped by show ("Show ×3").

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'netflix', 'NetflixViewingHistory.csv');
// "5/23/26" -> "2026-05-23"
const dayOf = (s) => { const [m, d, y] = s.trim().split('/').map(Number); return `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
// the show a title belongs to: what comes before ": Season 2…", else all but the last ": part"
const MARK = /:\s*(Season|Book|Series|Part|Episode|Volume|Chapter|Collection)\s+\w/i;
function series(title) {
  const m = title.match(MARK);
  if (m) return title.slice(0, m.index).trim();
  const parts = title.split(':');
  return parts.length >= 3 ? parts.slice(0, -1).join(':').trim() : parts.length === 2 ? parts[0].trim() : title.trim();
}

module.exports = {
  id: 'netflix',
  name: 'Netflix',
  describe: 'netflix.com/viewingactivity → Download all; save as _raw/netflix/NetflixViewingHistory.csv',
  folder: 'netflix',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const ref = { file: ctx.rel(file(ctx)) };
    for (const [i, line] of fs.readFileSync(file(ctx), 'utf8').split('\n').slice(1).entries()) {
      if (!line.trim()) continue;
      const parts = line.match(/("([^"]*)")|([^,]+)/g) || [];
      const title = (parts[0] || '').replace(/^"|"$/g, '').trim(), date = (parts[1] || '').replace(/^"|"$/g, '').trim();
      if (title && date) yield { id: `view:${i}`, kind: 'watch', day: dayOf(date), text: title, data: { series: series(title) }, ref: { ...ref, locator: `row ${i + 2}` } };
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) by.set(r.data.series, (by.get(r.data.series) || 0) + 1);
    const shows = [...by].sort((a, b) => b[1] - a[1]).map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
    return [{ label: 'Netflix', text: shows.join(', '), ref: { file: records[0].ref.file } }];
  },
};
