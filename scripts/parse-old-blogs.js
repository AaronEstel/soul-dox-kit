#!/usr/bin/env node
// Add old blog posts and their comments to the daily timeline: the blogs in config.blogs, recovered from
// the Wayback Machine into _raw/<dir>/ (see scripts/lib/old-blogs.js for how pages are merged).
//
// Usage: node scripts/parse-old-blogs.js [--dry]
//
// One line per post on its publication day (UTC, like the other parsers; RSS-dated posts get an
// [HH:MM] UTC time, page-dated ones none), with the word count and an opening excerpt that can
// later be replaced by a summary. One line per comment. Lines are deduped on the label and title
// (everything before the first " — "), so edited summaries aren't re-added.

const fs = require('fs');
const path = require('path');
const { loadBlogs } = require('./lib/old-blogs');
const { maskPII } = require('./lib/pii');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

const dry = process.argv.includes('--dry');
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const DAILY = path.join(DATA, 'timeline/daily');

const excerpt = (text, n = 220) => {
  const flat = text.replace(/^## .*$/gm, '').replace(/\s+/g, ' ').trim();
  return flat.length > n ? flat.slice(0, n).replace(/\s+\S*$/, '') + '…' : flat;
};
const words = text => (text.match(/\S+/g) || []).length;

const byDay = {};
const push = (day, line) => (byDay[day] ||= []).push(maskPII(line));

for (const blog of loadBlogs(findRaw())) {
  for (const p of blog.posts) {
    const day = p.date.slice(0, 10);
    const time = p.untimed ? '' : `[${p.date.slice(11, 16)}] `;
    const label = `**Blog post (${blog.name})**: "${p.title}"`;
    const src = p.textFrom || `_raw/${blog.dir}/ (title and date from an archive page)`;
    const body = p.text ? `(${words(p.text)} words) — ${excerpt(p.text)}` : '— title and date only; the text wasn\'t archived';
    push(day, `- ${time}${label} ${body} — *Source: ${src}*`);
    for (const c of p.comments) {
      if (!c.date) continue;
      const who = c.author === config.owner.name ? `${config.owner.name} replied` : `${c.author} commented`;
      push(c.date.slice(0, 10), `- [${c.date.slice(11, 16)}] **Blog comment (${blog.name})**: ${who} on "${p.title}" — ${excerpt(c.text, 200)} — *Source: ${p.textFrom || `_raw/${blog.dir}/`}*`);
    }
  }
}

// Dedupe key: label and title, ignoring the time and quote style; comments add the start of their text so a
// second comment by the same person on the same post isn't mistaken for the first. A post or comment already
// recorded on a neighbouring day counts too: the Wayback copies were dated by day, the SQL dumps by the minute.
const norm = s => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
const keyOf = l => {
  const rest = norm(l.replace(/^- (\[\d\d:\d\d\] )?/, ''));
  const parts = rest.split(' — ');
  const head = parts[0].replace(/ \(\d+ words\)$/, '');
  return /\*\*Blog comment/.test(head) ? head + ' — ' + (parts[1] || '').slice(0, 40) : head;
};
const dayShift = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const readDay = day => { const f = path.join(DAILY, `${day}.md`); return fs.existsSync(f) ? norm(fs.readFileSync(f, 'utf8')) : ''; };
const existingKeys = day => new Set(readDay(day).split('\n').filter(l => /\*\*Blog (post|comment)/.test(l)).map(keyOf));

let created = 0, updated = 0, added = 0;
for (const [day, lines] of Object.entries(byDay).sort()) {
  const file = path.join(DAILY, `${day}.md`);
  const near = new Set([...existingKeys(dayShift(day, -1)), ...existingKeys(day), ...existingKeys(dayShift(day, 1))]);
  const fresh = [...new Map(lines.filter(l => !near.has(keyOf(l))).map(l => [keyOf(l), l])).values()];
  if (!fresh.length) continue;
  if (!fs.existsSync(file)) {
    if (!dry) fs.writeFileSync(file, `# ${day}\n\n## Events\n${fresh.join('\n')}\n`);
    created++; added += fresh.length;
    continue;
  }
  const existing = fs.readFileSync(file, 'utf8');
  const toAdd = fresh;
  if (!toAdd.length) continue;
  // Insert after the last line of the Events section
  const L = existing.split('\n');
  let i = L.findIndex(l => /^## Events/.test(l));
  if (i < 0) { L.splice(1, 0, '', '## Events'); i = 2; }
  let j = i + 1;
  while (j < L.length && !/^## /.test(L[j])) j++;
  while (j > i + 1 && L[j - 1].trim() === '') j--;
  L.splice(j, 0, ...toAdd);
  if (!dry) fs.writeFileSync(file, L.join('\n'));
  updated++; added += toAdd.length;
}
console.log(`${dry ? '[dry] ' : ''}${added} lines: ${created} new day files, ${updated} updated`);
