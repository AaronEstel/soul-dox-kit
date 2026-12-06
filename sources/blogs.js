// Old blogs (config.blogs), recovered from the Wayback Machine and SQL dumps into _raw/<dir>/ (lib/old-blogs.js
// merges the pages). Records: posts and their comments, in the dump and search whole. Timeline: a line per post on
// its publication day ([HH:MM] when the time is known), with its word count and opening, and a line per comment.
// A post or comment already recorded on the day before or after counts as there (the Wayback copies were dated by
// day, the SQL dumps by the minute), matched on its label and title, ignoring the time and quote style.

const { loadBlogs } = require('../scripts/lib/old-blogs');

const excerpt = (text, n = 220) => { const flat = text.replace(/^## .*$/gm, '').replace(/\s+/g, ' ').trim(); return flat.length > n ? `${flat.slice(0, n).replace(/\s+\S*$/, '')}…` : flat; };
const words = (text) => (text.match(/\S+/g) || []).length;
const norm = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
// a line's identity: label and title; a comment's adds the start of its text, so two by one person differ
function keyOf(l) {
  const parts = norm(l.replace(/^- (\[\d\d:\d\d\] )?/, '')).split(' — ');
  const head = parts[0].replace(/ \(\d+ words\)$/, '');
  return /\*\*Blog comment/.test(head) ? `${head} — ${(parts[1] || '').slice(0, 40)}` : head;
}

module.exports = {
  id: 'blogs',
  name: 'Old blogs',
  describe: 'old blogs recovered from the Wayback Machine (and SQL dumps) into _raw/<dir>/, listed in config.blogs',
  folder: (ctx) => (ctx.config.blogs || []).map((b) => b.dir),
  detect: (ctx) => (ctx.config.blogs || []).length > 0,
  dedupe: 'line',
  dump: 'posts',

  *read(ctx) {
    const owner = ctx.config.owner.name;
    for (const blog of loadBlogs(ctx.RAW)) {
      for (const [i, p] of blog.posts.entries()) {
        const ref = { file: p.textFrom || `_raw/${blog.dir}/ (title and date from an archive page)` };
        yield {
          // a post with a time is filed on the owner's local day at that moment; one known only by its date, on that date
          id: `${blog.dir}:${i}`, kind: 'post', ...(p.untimed ? { day: p.date.slice(0, 10) } : { time: Date.parse(p.date) }),
          thread: `Blog post (${blog.name}) "${p.title}"${p.untimed ? ' (date only)' : ''}`, text: `\n${p.text || '(text not archived)'}`,
          data: { label: `Blog post (${blog.name})`, untimed: p.untimed, line: `"${p.title}" ${p.text ? `(${words(p.text)} words) — ${excerpt(p.text)}` : "— title and date only; the text wasn't archived"}` },
          ref,
        };
        for (const [j, c] of p.comments.entries()) {
          if (!c.date) continue;
          yield {
            id: `${blog.dir}:${i}:${j}`, kind: 'comment', time: Date.parse(c.date),
            thread: `Blog comment (${blog.name}) by ${c.author} on "${p.title}"`, text: c.text,
            data: { label: `Blog comment (${blog.name})`, line: `${c.author === owner ? `${owner} replied` : `${c.author} commented`} on "${p.title}" — ${excerpt(c.text, 200)}` },
            ref: { file: p.textFrom || `_raw/${blog.dir}/` },
          };
        }
      }
    }
  },

  lines: (records) => records.map((r) => ({ ...(r.data.untimed ? {} : { time: r.time }), label: r.data.label, text: r.data.line, ref: r.ref })),

  // recorded already on this day or a neighbouring one
  present(l, { day, read, shift }) {
    const k = keyOf(l.line.replace(/ — \*Source:.*$/, ''));
    return [-1, 0, 1].some((n) => norm(read(shift(day, n))).split('\n').filter((x) => /\*\*Blog (post|comment)/.test(x)).some((x) => keyOf(x) === k));
  },
};
