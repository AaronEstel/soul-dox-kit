// Roam Research, exported as Markdown into _raw/Roam Research/extracted/. Daily pages ("April 14th, 2021.md") are
// records; topic pages are read by following links from them (see CLAUDE.md). Timeline: a line per top-level
// block of a daily page, "**Roam (Section)**" for a [[Section]] block's items and "**Roam note**" for the rest.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'Roam Research', 'extracted');
const MONTHS = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12 };
const strip = (t) => t.replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
const truncate = (t, max = 220) => (t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, '')}…` : t);

// nested "- " bullets -> [{ text, children }]
function blocks(content) {
  const root = [], stack = [{ depth: -1, children: root }];
  for (const raw of content.split('\n')) {
    const m = raw.match(/^( *)- ([\s\S]*)$/);
    if (!raw.trim() || !m) continue;
    const node = { text: m[2].trim(), children: [] };
    while (stack.length > 1 && stack.at(-1).depth >= m[1].length) stack.pop();
    stack.at(-1).children.push(node);
    stack.push({ depth: m[1].length, children: node.children });
  }
  return root;
}

module.exports = {
  id: 'roam',
  name: 'Roam Research',
  describe: 'Roam → … → Export All (Markdown); unzip into _raw/Roam Research/extracted/',
  folder: 'Roam Research/extracted',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  dump: 'posts',

  *read(ctx) {
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.endsWith('.md')).sort()) {
      const m = f.match(/^(\w+) (\d+)(?:st|nd|rd|th), (\d{4})\.md$/);
      if (!m || !MONTHS[m[1]]) continue;
      const content = fs.readFileSync(path.join(dir(ctx), f), 'utf8');
      yield {
        id: f, kind: 'note', time: Date.parse(`${m[1]} ${m[2]}, ${m[3]} 12:00:00 GMT-0500`),   // the page has a date, not a time
        thread: `Roam daily page (${m[1]} ${m[2]}, ${m[3]})`, text: `\n${content.trim()}`,
        data: { content },
        ref: { file: `Roam Research/extracted/${f}` },   // as the timeline has always cited it
      };
    }
  },

  lines(records) {
    const out = [];
    for (const r of records) {
      if (!r.data.content.trim()) continue;
      for (const b of blocks(r.data.content)) {
        const section = b.text.match(/^\[\[([^\]]+)\]\]$/);
        if (section) {
          const items = b.children.map((c) => strip(c.text)).filter(Boolean);
          if (items.length) out.push({ label: `Roam (${section[1]})`, text: truncate(items.join('; ')), ref: r.ref });
        } else {
          const top = strip(b.text);
          if (!top) continue;
          const first = b.children.length ? strip(b.children[0].text) : '';
          // rollups rewrite what follows the " — ", so the note's opening is enough to know it's there
          out.push({ label: 'Roam note', text: truncate(first ? `${top} — ${first}` : top), ref: r.ref, seenAs: first && top.length < 220 ? [`**Roam note**: ${top} — `] : [] });
        }
      }
    }
    return out;
  },
};
