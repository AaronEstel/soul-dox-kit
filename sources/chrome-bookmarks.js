// Chrome bookmarks, from Google Takeout (_raw/google/extracted/Takeout/Chrome/Bookmarks.html, the Netscape format):
// each bookmark with the day it was added and the folder it's in. Timeline: a line a day for bookmarks added,
// grouped by folder. Every bookmark is a detail record (search finds it; source-dump.js prints it with --all), and
// its link goes to fetch-links.js like any other.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Chrome', 'Bookmarks.html');
const ROOTS = /^(Bookmarks( bar| Bar)?|Bookmark Bar|Other Bookmarks|Synced Bookmarks|Mobile Bookmarks)$/i;
const plain = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
const cut = (s, n = 70) => (s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, '')}…`);

module.exports = {
  id: 'chrome-bookmarks',
  name: 'Chrome bookmarks',
  describe: 'Google Takeout → Chrome; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Chrome',
  family: 'google',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'label',
  dump: 'posts',

  *read(ctx) {
    const stack = [], seen = new Set();
    let pending = null;
    for (const line of fs.readFileSync(file(ctx), 'utf8').split(/\r?\n/)) {
      const h3 = line.match(/<H3[^>]*>([^<]*)<\/H3>/i);
      if (h3) { pending = plain(h3[1]); continue; }
      if (/<DL>/i.test(line)) { stack.push(pending || ''); pending = null; continue; }
      if (/<\/DL>/i.test(line)) { stack.pop(); continue; }
      const a = line.match(/<A HREF="([^"]*)"[^>]*?ADD_DATE="(\d+)"[^>]*>([^<]*)<\/A>/i);
      if (!a) continue;
      const time = +a[2] * 1000, url = plain(a[1]), title = plain(a[3]) || url;
      if (time < Date.UTC(2000, 0, 1) || !/^https?:/i.test(url)) continue;   // 1969: no date kept; javascript: bookmarklets
      const id = `${a[2]}:${url}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const where = stack.filter((f) => f && f.trim() && !ROOTS.test(f.trim()));
      yield { id, kind: 'bookmark', time, text: title, links: [url], detail: true, data: { folder: where.join(' / ') }, ref: { file: ctx.rel(file(ctx)) } };
    }
  },

  lines(records) {
    if (!records.length) return [];
    const by = new Map();
    for (const r of [...records].sort((a, b) => a.time - b.time)) (by.get(r.data.folder) || by.set(r.data.folder, []).get(r.data.folder)).push(r);
    const groups = [...by.entries()].sort((a, b) => b[1].length - a[1].length);
    const parts = groups.slice(0, 8).map(([folder, rs]) => {
      const t = [...new Set(rs.map((r) => cut(r.text)))];
      const titles = t.slice(0, 5).map((x) => `"${x}"`).join(', ') + (t.length > 5 ? ` and ${t.length - 5} more` : '');
      return folder ? `in "${folder}" (${rs.length}): ${titles}` : titles;
    });
    if (groups.length > 8) parts.push(`${groups.slice(8).reduce((n, [, rs]) => n + rs.length, 0)} more in ${groups.length - 8} other folders`);
    return [{ label: 'Chrome bookmarks', aside: `${records.length} added`, text: parts.join('; '), ref: records[0].ref }];
  },
};
