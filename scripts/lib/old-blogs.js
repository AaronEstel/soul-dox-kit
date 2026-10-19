// Extract posts and comments from old WordPress blogs, as saved from the Wayback Machine (the Internet
// Archive) into _raw/. The blogs are listed in config.blogs: [{ name, dir: <folder under _raw>, base: <the
// blog's old URL, e.g. 'http://example.com/blog/'> }].
// Each folder has html/ (crawled pages) and may have snapshots/ (the same page at several
// capture dates). Sources merged per post: an archived RSS feed, single-post pages (full text
// and comments), homepage snapshots (full text) and archive/category pages (title and date only).
// Used by scripts/parse-old-blogs.js and scripts/source-dump.js.

const fs = require('fs');
const path = require('path');
const config = require('./config');

const BLOGS = config.blogs;

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
function decode(s) {
  return s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}

// HTML fragment → readable plain text (paragraphs, list items, headings); drops the share widget
function toText(html) {
  const cut = html.search(/<div class="sociable"/);
  if (cut >= 0) html = html.slice(0, cut);
  return decode(html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<h\d[^>]*>/gi, '\n## ')
    .replace(/<\/(p|div|h\d|blockquote|ul|ol|li)>/gi, '\n')
    .replace(/<(p|div|blockquote|ul|ol)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Inner HTML of the element of type `tag` that opens at `start` (handles nesting)
function innerAt(html, start, tag = 'div') {
  const open = html.indexOf('>', start) + 1;
  const re = new RegExp(`<${tag}\\b|</${tag}>`, 'gi');
  re.lastIndex = open;
  let depth = 1, m;
  while ((m = re.exec(html))) {
    depth += m[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return html.slice(open, m.index);
  }
  return html.slice(open);
}

function keyOf(url) {
  const u = url.replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  return u.split('/').pop();
}

function post(posts, url) {
  const k = keyOf(url);
  return posts[k] ||= { key: k, url: url.replace(/#.*$/, ''), comments: [], tags: [] };
}
// Drop blog furniture: Word paste junk, "Related posts" lists, Technorati tags, comment counts
function clean(text) {
  return text
    .replace(/Normal 0 false false false EN-US X-NONE X-NONE\s*/g, '')
    .replace(/\n(Related posts:|No related posts\.)[\s\S]*$/, '')
    .replace(/\nTechnorati Tags:.*$/m, '')
    .replace(/\n\{ \d+ comments? \}\s*$/, '')
    .replace(/\n?(Read the rest of this entry »|Continue reading.*)$/, '')
    .replace(/\n{3,}/g, '\n\n').trim();
}
function setText(p, text, from) {
  text = clean(text);
  if (text.length > (p.text || '').length) { p.text = text; p.textFrom = from; }
}
function addTags(p, list) {
  p.tags = [...new Set([...p.tags, ...list.flatMap(t => decode(t).split(',')).map(t => t.trim().toLowerCase()).filter(Boolean)])];
}

function fromFeed(xml, posts, file) {
  for (const item of xml.split('<item>').slice(1)) {
    const get = tag => (item.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`)) || [])[1] || '';
    const cdata = s => s.replace(/^<!\[CDATA\[|\]\]>$/g, '');
    const url = get('link').trim();
    if (!url) continue;
    const p = post(posts, url);
    p.title = decode(get('title'));
    p.date = new Date(get('pubDate')).toISOString();
    p.untimed = false;
    p.id ||= (get('guid').match(/\?p=(\d+)/) || [])[1];
    addTags(p, [...item.matchAll(/<category><!\[CDATA\[([^\]]*)\]\]><\/category>/g)].map(m => m[1]));
    setText(p, toText(cdata(get('content:encoded')) || cdata(get('description'))), file);
  }
}

// WordPress's Thesis theme
function fromThesis(html, file, posts, pageUrl) {
  for (const m of html.matchAll(/<div class="[^"]*\bpost_box\b[^"]*" id="post-(\d+)">/g)) {
    const box = innerAt(html, m.index);
    const link = (box.match(/class="entry-title"[^>]*>\s*<a href="([^"]+)"/) || [])[1];
    const url = link || (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1] || pageUrl;
    if (!url) continue;
    const titleHtml = (box.match(/class="entry-title"[^>]*>([\s\S]*?)<\/h[12]>/) || [])[1] ||
      (box.match(/<h1>([\s\S]*?)<\/h1>/) || [])[1] || '';
    const p = post(posts, url);
    p.id ||= m[1];
    p.title ||= toText(titleHtml);
    const day = (box.match(/class="published" title="(\d{4}-\d\d-\d\d)"/) || [])[1];
    if (day && !p.date) { p.date = `${day}T12:00:00.000Z`; p.untimed = true; }
    const ci = box.search(/<div class="format_text/);
    if (ci >= 0) setText(p, toText(innerAt(box, ci)), file);
    addTags(p, [...box.matchAll(/rel="(?:category )?tag[^"]*">([^<]+)</g)].map(t => t[1]));
  }
  const list = html.indexOf('<dl id="comment_list"');
  if (list >= 0 && pageUrl) {
    const p = post(posts, pageUrl);
    const dl = html.slice(list, html.indexOf('</dl>', list));
    for (const c of dl.split(/<dt class="comment/).slice(1)) {
      const id = (c.match(/id="comment-(\d+)"/) || [])[1];
      if (p.comments.some(x => x.id === id)) continue;
      const author = toText((c.match(/<span class="comment_author">([\s\S]*?)<\/span>/) || [])[1] || '');
      const when = toText((c.match(/<span class="comment_time">([\s\S]*?)<\/span>/) || [])[1] || '');
      const bi = c.search(/<div class="format_text" id="comment-body-/);
      p.comments.push({ id, author, when, text: bi >= 0 ? toText(innerAt(c, bi)) : '' });
    }
  }
}

// Orange Techno theme (homepage): <li class="post" id="post-N">
function fromOrange(html, file, posts) {
  for (const m of html.matchAll(/<li class="post" id="post-(\d+)">/g)) {
    const li = innerAt(html, m.index, 'li');
    const link = (li.match(/<h2><a href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>/) || []);
    if (!link[1]) continue;
    const p = post(posts, link[1]);
    p.id ||= m[1];
    p.title ||= toText(link[2]);
    const ymd = link[1].match(/\/(\d{4})\/(\d\d)\/(\d\d)\//);
    if (ymd && !p.date) { p.date = `${ymd[1]}-${ymd[2]}-${ymd[3]}T12:00:00.000Z`; p.untimed = true; }
    const ei = li.search(/<div class="entry">/);
    if (ei >= 0) setText(p, toText(innerAt(li, ei)), file);
    addTags(p, [...li.matchAll(/rel="(?:category )?tag">([^<]+)</g)].map(t => t[1]));
  }
}

// WordPress database dumps (from a backup drive; _raw/<blog>/sql/*.sql). The fullest source:
// every post's text, exact time (post_date_gmt) and every approved comment, plus unpublished pages.
function sqlRows(sql, table) {
  const rows = [];
  const re = new RegExp('INSERT INTO `' + table + '` \\(([^)]*)\\) VALUES\\s*', 'g');
  let m;
  while ((m = re.exec(sql))) {
    const cols = m[1].split(',').map(c => c.trim().replace(/`/g, ''));
    let i = re.lastIndex, row = null, cur = null, tok = '';
    for (; i < sql.length; i++) {
      const c = sql[i];
      if (cur !== null) {
        if (c === '\\') { const n = sql[++i]; cur += { n: '\n', r: '\r', t: '\t', 0: '\0' }[n] ?? n; }
        else if (c === "'" && sql[i + 1] === "'") { cur += "'"; i++; }
        else if (c === "'") { row.push(cur); cur = null; }
        else cur += c;
        continue;
      }
      if (row === null) { if (c === '(') { row = []; tok = ''; } else if (c === ';') break; continue; }
      if (c === "'") { cur = ''; continue; }
      if (c === ',' || c === ')') {
        if (tok.trim()) row.push(tok.trim() === 'NULL' ? null : tok.trim());
        tok = '';
        if (c === ')') { if (row.length === cols.length) rows.push(Object.fromEntries(cols.map((k, j) => [k, row[j]]))); row = null; }
        continue;
      }
      tok += c;
    }
    re.lastIndex = i;
  }
  return rows;
}
const gmt = (s) => (s && !s.startsWith('0000') ? new Date(s.replace(' ', 'T') + 'Z').toISOString() : null);
function fromSql(sql, posts, pages, rel, base) {
  const prefix = (sql.match(/INSERT INTO `(\w+?)_posts`/) || [])[1] || 'wp';
  const comments = sqlRows(sql, `${prefix}_comments`).filter(c => c.comment_approved === '1');
  for (const r of sqlRows(sql, `${prefix}_posts`)) {
    if (!['post', 'page'].includes(r.post_type) || !['publish', 'private'].includes(r.post_status)) continue;
    const slug = r.post_name || String(r.ID);
    const text = toText((r.post_content || '').replace(/\r?\n\r?\n/g, '</p><p>').replace(/\r?\n/g, '<br>'));
    if (r.post_type === 'page' && r.post_status === 'publish') { pages[slug] ||= { url: base + slug + '/', file: rel, text }; continue; }
    const p = post(posts, base + slug + '/');
    p.id ||= r.ID;
    p.title ||= decode(r.post_title || '');   // keep the published (curly-quoted) title when the Wayback copy had it
    const when = gmt(r.post_date_gmt) || gmt(r.post_date);
    if (when) { p.date = when; p.untimed = false; }
    if (r.post_status === 'private') p.private = true;
    setText(p, text, rel);
    for (const c of comments.filter(c => c.comment_post_ID === r.ID)) {
      if (p.comments.some(x => x.id === c.comment_ID)) continue;
      p.comments.push({ id: c.comment_ID, author: decode(c.comment_author || ''), when: '', date: gmt(c.comment_date_gmt), text: toText((c.comment_content || '').replace(/\r?\n/g, '<br>')) });
    }
  }
}

// Parse "May 31, 2009 at 10:59 PM" (blog local time, treated as a fixed UTC-5)
function commentDate(when) {
  const m = when.match(/([A-Z][a-z]+ \d+, \d{4}) at (\d+):(\d+) ([AP]M)/i);
  if (!m) return null;
  const h = +m[2] % 12 + (m[4].toUpperCase() === 'PM' ? 12 : 0);
  const d = new Date(`${m[1]} ${String(h).padStart(2, '0')}:${m[3]}:00 GMT-0500`);
  return isNaN(d) ? null : d.toISOString();
}

function loadOne(rawRoot, blog) {
  const root = path.join(rawRoot, blog.dir);
  if (!fs.existsSync(root)) return null;
  const manifestFile = path.join(root, 'manifest.json');
  const manifest = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : {};
  const urlOfFile = Object.fromEntries(Object.entries(manifest).filter(([, e]) => e.file).map(([u, e]) => [e.file, u]));
  const files = [];
  for (const sub of ['html', 'snapshots']) {
    const d = path.join(root, sub);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d).filter(f => f.endsWith('.html'))) files.push([sub, f]);
  }
  const posts = {};
  const pages = {};
  for (const [sub, f] of files) {
    const html = fs.readFileSync(path.join(root, sub, f), 'utf8');
    const rel = `_raw/${blog.dir}/${sub}/${f}`;
    if (/<rss\b/.test(html.slice(0, 500))) {
      // Comment feeds ("Comments on: ...") repeat comments already read from the post pages
      if (!/<title>Comments on:/.test(html)) fromFeed(html, posts, rel);
      continue;
    }
    const pageUrl = urlOfFile[f];
    // Standalone pages (About, Experiments): a Thesis post box with a plain <h1> title
    if (pageUrl && /\/(about|experiments)\/$/.test(pageUrl)) {
      const i = html.search(/<div class="format_text/);
      if (i >= 0) pages[keyOf(pageUrl)] = { url: pageUrl, file: rel, text: toText(innerAt(html, i)) };
      continue;
    }
    fromThesis(html, rel, posts, pageUrl && /\/\d{4}\/\d\d\/\d\d\/|\/blogin\/[^/]+\/$/.test(pageUrl) ? pageUrl : null);
    fromOrange(html, rel, posts);
  }
  const sqlDir = path.join(root, 'sql');
  if (fs.existsSync(sqlDir)) for (const f of fs.readdirSync(sqlDir).filter(f => f.endsWith('.sql'))) {
    fromSql(fs.readFileSync(path.join(sqlDir, f), 'utf8'), posts, pages, `_raw/${blog.dir}/sql/${f}`, blog.base);
  }
  const list = Object.values(posts).filter(p => p.title && p.date && !/\/(category|tag|page)\//.test(p.url))
    .map(p => ({ ...p, blog: blog.name, comments: p.comments.map(c => ({ ...c, date: c.date || commentDate(c.when) })) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { ...blog, posts: list, pages };
}

function loadBlogs(rawRoot) {
  return BLOGS.map(b => loadOne(rawRoot, b)).filter(Boolean);
}

module.exports = { loadBlogs, toText };
