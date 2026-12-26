// Splits the archive's markdown into passages for the search index: day files, monthly and yearly summaries,
// dossiers (each with the lines generated from the person's tags), memory docs, life/ notes and genetics/ (annotate-genome.js). Each passage keeps its file, first line, date and a short heading, so a
// hit can be cited and opened. The text that gets embedded drops what only adds noise for matching (source
// paths, bold markers, rollup stamps) and starts with context the passage itself may not say ("2014-03-07,
// Friday", "Dossier: Jane Doe — 2016").

const fs = require('fs');
const path = require('path');

const MAX = 1100;   // characters of passage text per chunk (bge-small reads ~512 tokens)
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// One line of markdown as plain text for matching and display
function clean(line) {
  return line
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s+—\s+\*Source:[^*]*\*\s*$/, '')       // " — *Source: _raw/...*"
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')         // [text](link) -> text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[ \t]+$/, '');
}

// Group consecutive lines (with their line numbers) into chunks of at most MAX characters; a single longer line
// is split on sentence boundaries.
function pack(lines, max = MAX) {
  const chunks = [];
  let cur = null;
  const push = () => { if (cur && cur.text.trim()) chunks.push(cur); cur = null; };
  for (const { n, text } of lines) {
    if (!text.trim()) continue;
    const pieces = text.length <= max ? [text] : text.match(new RegExp(`[\\s\\S]{1,${max}}(?:[.!?](?=\\s)|\\s|$)`, 'g')) || [text];
    for (const piece of pieces) {
      if (cur && cur.text.length + piece.length + 1 > max) push();
      if (!cur) cur = { line: n, text: '' };
      cur.text += (cur.text ? '\n' : '') + piece.trim();
    }
  }
  push();
  return chunks;
}

const numbered = text => text.split('\n').map((t, i) => ({ n: i + 1, raw: t }));

// Day-file lines that log activity (searches, pages opened, plays, watches, follows) rather than say something.
// They're packed apart from the rest so they don't dilute a day's messages and posts, and search ranks these
// 'activity' passages a little lower.
const ACTIVITY = new RegExp(`^(?:\\[[^\\]]*\\]\\s*)?(?:${[
  'Opened from Google', 'Google (?:Images )?searches', 'Google Images', 'Google Shopping', 'Google Developers', 'Google Fit',
  'Google Maps', 'Google Play', 'Play Store', 'Read from Google Discover', 'Viewed on Android', 'YouTube', 'Spotify',
  'Prime Video', 'Netflix', 'Phone apps used', 'Alexa', 'Xbox', 'Steam', 'Gmail', 'Facebook Reaction',
  'Facebook Friend Added', 'Bluesky Follow', 'Instagram Follow', 'Followed on TikTok', 'Screenshots', 'Edge',
  'Chrome', 'Brave', 'Firefox', 'Safari', 'MacBook downloads', 'Mac downloads', 'Browser', 'Bookmarks', 'Searches', 'Amazon subscription', 'Web pages',
].join('|')})\\b`);

function dayChunks(rel, text) {
  const date = path.basename(rel, '.md');
  const d = new Date(`${date}T12:00:00Z`);
  const head = isNaN(d) ? date : `${date}, ${DOW[d.getUTCDay()]}`;
  const lines = numbered(text).filter(l => !/^#/.test(l.raw)).map(l => ({ n: l.n, text: clean(l.raw).replace(/^- /, '') }));
  const isActivity = l => ACTIVITY.test(l.text);
  return [
    ...pack(lines.filter(l => !isActivity(l))).map(c => ({ kind: 'day', date, title: head, ...c, embed: `${head}\n${c.text}` })),
    ...pack(lines.filter(isActivity)).map(c => ({ kind: 'activity', date, title: `${head} (activity)`, ...c, embed: `${head}, activity\n${c.text}` })),
  ];
}

// Markdown split into sections by headings; each section packed separately with its heading as context
function sectionChunks(text, { kind, date, title, prefix }) {
  const out = [];
  let heading = '', lines = [];
  const flush = () => {
    for (const c of pack(lines)) out.push({ kind, date, title: heading ? `${title} — ${heading}` : title, ...c, embed: `${prefix}${heading ? ` — ${heading}` : ''}\n${c.text}` });
    lines = [];
  };
  for (const { n, raw } of numbered(text)) {
    const h = raw.match(/^#{1,4}\s+(.*)/);
    if (h) {
      if (/^#\s/.test(raw) && !heading && !lines.length) continue; // the document title
      flush();
      heading = clean(h[1]);
      continue;
    }
    if (/^<!--/.test(raw.trim())) continue;
    lines.push({ n, text: clean(raw).replace(/^\s*[-*] /, '- ') });
  }
  flush();
  return out;
}

function docTitle(text, fallback) {
  const m = text.match(/^#\s+(.*)/m);
  return m ? clean(m[1]) : fallback;
}

// Every passage in the archive: [{ file, kind, date, title, line, text, embed }]
function archiveChunks(DATA) {
  const out = [];
  const add = (rel, list) => { for (const c of list) out.push({ file: rel.replace(/\\/g, '/'), ...c }); };
  const read = rel => fs.readFileSync(path.join(DATA, rel), 'utf8');
  const listMd = dir => {
    const full = path.join(DATA, dir);
    if (!fs.existsSync(full)) return [];
    const res = [];
    const walk = (d, r) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(d, e.name), path.join(r, e.name));
        else if (e.name.endsWith('.md')) res.push(path.join(r, e.name));
      }
    };
    walk(full, dir);
    return res.sort();
  };
  // the days as they read (lib/days.js): a day file alone lacks the lines generated for it. Line numbers are
  // the merged day's, which is what read_archive returns for a day.
  const store = require('./store');
  for (const day of store.days()) { const rel = `timeline/daily/${day}.md`; add(rel, dayChunks(rel, store.dayText(day))); }
  for (const rel of listMd('timeline/monthly')) {
    const ym = path.basename(rel, '.md');
    const [y, m] = ym.split('-').map(Number);
    const label = `${MONTHS[m - 1] || ''} ${y}`.trim();
    add(rel, sectionChunks(read(rel), { kind: 'month', date: ym, title: `${label} (monthly summary)`, prefix: `Monthly summary, ${label}` }));
  }
  for (const rel of listMd('timeline/yearly')) {
    const y = path.basename(rel, '.md');
    const text = read(rel);
    const t = docTitle(text, y);
    add(rel, sectionChunks(text, { kind: 'year', date: y, title: `${t} (yearly summary)`, prefix: `Yearly summary, ${t}` }));
  }
  // dossiers as they read (lib/tags.js): the file, then the section generated from the person's tags, so a tag
  // is found under its person. Line numbers are that text's, which is what read_archive returns for a dossier.
  // Someone tagged before their dossier was written is indexed from the tags alone.
  const tags = require('./tags');
  for (const rel of [...listMd('people'), ...tags.withoutFile().map(slug => path.join('people', `${slug}.md`))]) {
    const text = tags.dossier(path.basename(rel, '.md'));
    const name = docTitle(text, path.basename(rel, '.md'));
    // dossiers are one bullet list: pack bullets, each chunk headed with the person's name
    const lines = numbered(text).filter(l => !/^#/.test(l.raw)).map(l => ({ n: l.n, text: clean(l.raw).replace(/^\s*[-*] /, '- ') }));
    add(rel, pack(lines).map(c => ({ kind: 'person', date: null, title: `Dossier: ${name}`, ...c, embed: `Dossier: ${name}\n${c.text}` })));
  }
  // links fetch-links.js has read, on the day each was first shared: what the page was about
  const { loadStore } = require('./links');
  for (const e of loadStore(DATA).values()) {
    if (!e.title && !e.excerpt && !e.description) continue;
    const head = `Link: ${e.title || e.url}`;
    const text = [e.url, e.title, e.site && e.published ? `${e.site}, ${e.published}` : e.site || e.published, e.description, e.excerpt].filter(Boolean).join('\n');
    for (const c of pack([{ n: 0, text }])) out.push({ file: `timeline/daily/${e.first}.md`, kind: 'link', date: e.first, title: head, line: null, text: c.text, embed: `${head}\n${c.text}` });
  }
  for (const dir of ['memory', 'life', 'genetics']) {
    for (const rel of listMd(dir)) {
      const text = read(rel);
      const t = docTitle(text, path.basename(rel, '.md'));
      add(rel, sectionChunks(text, { kind: dir, date: null, title: t, prefix: t }));
    }
  }
  return out;
}

module.exports = { archiveChunks, pack, clean, MAX };
