// Chrome history from Google Takeout (_raw/google/extracted/Takeout/Chrome/History.json). One record per visit;
// the timeline gets one line a day: pages, sites, and the five sites visited most.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Chrome', 'History.json');
const domain = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; } };

module.exports = {
  id: 'chrome',
  name: 'Chrome history',
  describe: 'Google Takeout → Chrome; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Chrome',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const ref = { file: ctx.rel(file(ctx)) };
    for (const [i, e] of (JSON.parse(fs.readFileSync(file(ctx), 'utf8'))['Browser History'] || []).entries()) {
      if (!e.time_usec || !domain(e.url)) continue;
      yield { id: `visit:${i}`, kind: 'visit', time: Math.floor(e.time_usec / 1000), text: e.title || '', links: [e.url], data: { domain: domain(e.url) }, ref };
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) by.set(r.data.domain, (by.get(r.data.domain) || 0) + 1);
    const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([d]) => d).join(', ');
    return [{ label: 'Chrome', text: `${records.length} pages across ${by.size} sites — ${top}${by.size > 5 ? ` (+${by.size - 5} more)` : ''}`, ref: records[0].ref }];
  },
};
