// YouTube watch and search history, from Google Takeout (_raw/google/extracted/Takeout/YouTube and YouTube Music/
// history/watch-history.html and search-history.html). Each entry is filed on the date it shows (in the export's
// own time zone). Timeline: a line a day for videos watched (grouped by channel) and one for searches.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'YouTube and YouTube Music', 'history');
const MONTHS = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12, Jan: 1, Feb: 2, Mar: 3, Apr: 4, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const dayOf = (s) => { const m = s.match(/(\w+)\s+(\d+),\s+(\d{4})/); return m && MONTHS[m[1]] ? `${m[3]}-${String(MONTHS[m[1]]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}` : null; };
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const CELL = /class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">([\s\S]*?)<\/div>/g;

module.exports = {
  id: 'youtube',
  name: 'YouTube history',
  describe: 'Google Takeout → YouTube and YouTube Music (history); unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/YouTube and YouTube Music',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const wf = path.join(dir(ctx), 'watch-history.html');
    if (fs.existsSync(wf)) {
      for (const [i, m] of [...fs.readFileSync(wf, 'utf8').matchAll(CELL)].entries()) {
        const inner = m[1];
        if (!inner.includes('Watched')) continue;
        const t = inner.match(/Watched[\s ]<a[^>]*>([\s\S]*?)<\/a>/);
        if (!t) continue;
        const ch = inner.match(/<\/a>[\s ]*<br>[\s ]*<a[^>]*>([^<]+)<\/a>/);
        const when = inner.match(/(\w+ \d+, \d{4},\s+[\d:]+\s+[AP]M\s+\w+)\s*$/m) || inner.replace(/<[^>]+>/g, ' ').match(/([A-Z][a-z]+ \d+, \d{4})/);
        const day = when && dayOf(when[1]);
        const link = (inner.match(/href="(https:\/\/www\.youtube\.com\/watch\?v=[^"]+)"/) || [])[1];
        if (day) yield { id: `watch:${i}`, kind: 'watch', day, text: decode(t[1]), links: link ? [decode(link)] : [], data: { channel: ch ? decode(ch[1]) : null }, ref: { file: ctx.rel(wf) } };
      }
    }
    const sf = path.join(dir(ctx), 'search-history.html');
    if (fs.existsSync(sf)) {
      for (const [i, m] of [...fs.readFileSync(sf, 'utf8').matchAll(CELL)].entries()) {
        const inner = m[1];
        if (!inner.includes('Searched')) continue;
        const t = inner.match(/Searched(?:\s+for)?\s+<a[^>]*>([^<]+)<\/a>/) || inner.match(/Searched(?:\s+for)?\s+([^\n<]+)/);
        const when = inner.replace(/<[^>]+>/g, ' ').match(/([A-Z][a-z]+ \d+, \d{4})/);
        const day = when && dayOf(when[1]);
        if (t && day) yield { id: `search:${i}`, kind: 'search', day, text: decode(t[1]).trim(), ref: { file: ctx.rel(sf) } };
      }
    }
  },

  lines(records) {
    const out = [];
    const watched = records.filter((r) => r.kind === 'watch');
    if (watched.length) {
      const by = new Map();
      for (const r of watched) { const k = r.data.channel || 'unknown'; (by.get(k) || by.set(k, []).get(k)).push(r.text); }
      const parts = [...by].sort((a, b) => b[1].length - a[1].length).map(([ch, ts]) => (ts.length > 2 ? `${ch} ×${ts.length}` : ts.map((t) => `"${t.slice(0, 50)}"`).join(', '))).join('; ');
      out.push({ label: 'YouTube', text: `watched ${watched.length} video(s) — ${parts}`, ref: watched[0].ref });
    }
    const searched = records.filter((r) => r.kind === 'search').map((r) => r.text);
    if (searched.length) out.push({ label: 'YouTube search', text: `${[...new Set(searched)].slice(0, 5).map((t) => `"${t}"`).join(', ')}${searched.length > 5 ? ` (+${searched.length - 5} more)` : ''}`, ref: records.find((r) => r.kind === 'search').ref });
    return out;
  },
};
