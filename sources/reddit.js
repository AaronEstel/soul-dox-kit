// Reddit (reddit.com/settings/data-request), one export folder per account under _raw/reddit/<account>/:
// posts.csv, comments.csv and messages_archive.csv. Posts and comments stand alone in source-dump.js and search;
// private messages are conversations. Timeline: a line per post and comment for the accounts in
// config.reddit.accounts ({ dir, handle }).

const fs = require('fs');
const path = require('path');

// CSV with quoted fields that hold commas, quotes and newlines -> [{ header: value }]
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
}
const when = (s) => Date.parse(s.replace(' UTC', 'Z').replace(' ', 'T'));
const clip = (s) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);

module.exports = {
  id: 'reddit',
  name: 'Reddit',
  describe: 'reddit.com/settings/data-request; unzip each account into _raw/reddit/<account>/',
  folder: 'reddit',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'reddit')),
  dedupe: 'line',
  dump: { comment: 'posts', post: 'posts', message: 'thread' },

  *read(ctx) {
    const rd = path.join(ctx.RAW, 'reddit');
    const handles = new Map(((ctx.config.reddit || {}).accounts || []).map((a) => [a.dir, a.handle]));
    for (const acct of fs.readdirSync(rd)) {
      const dir = path.join(rd, acct);
      if (!fs.statSync(dir).isDirectory()) continue;
      const read = (f) => (fs.existsSync(path.join(dir, f)) ? parseCsv(fs.readFileSync(path.join(dir, f), 'utf8')) : []);
      const ref = (f, i) => ({ file: ctx.rel(path.join(dir, f)), locator: `row ${i + 2}` });
      const handle = handles.get(acct);
      for (const [i, c] of read('comments.csv').entries()) {
        const ms = when(c.date || '');
        if (!Number.isFinite(ms)) continue;
        const body = (c.body || '').replace(/\r/g, '').trim(), sub = (c.subreddit || '').trim();
        yield { id: `${acct}:c:${c.id || i}`, kind: 'comment', time: ms, thread: `Reddit u/${acct} comment r/${c.subreddit}`, text: c.body,
          data: handle && { label: 'Reddit Comment', aside: `${handle}, r/${sub}`, text: `"${clip(body)}"` }, ref: ref('comments.csv', i) };
      }
      for (const [i, p] of read('posts.csv').entries()) {
        const ms = when(p.date || '');
        if (!Number.isFinite(ms)) continue;
        const title = (p.title || '').replace(/\r/g, '').trim(), body = (p.body || '').replace(/\r/g, '').trim(), sub = (p.subreddit || '').trim();
        yield { id: `${acct}:p:${p.id || i}`, kind: 'post', time: ms, thread: `Reddit u/${acct} post r/${p.subreddit}`, text: `"${p.title}" ${p.body || p.url}`,
          data: handle && { label: 'Reddit Post', aside: `${handle}, r/${sub}`, text: body ? `${title} — ${clip(body)}` : title }, ref: ref('posts.csv', i) };
      }
      const pms = read('messages_archive.csv');
      const first = new Map();
      for (const m of pms) { const k = m.thread_id || m.subject; if (!first.has(k)) first.set(k, m.subject); }
      for (const [i, m] of pms.entries()) {
        const ms = when(m.date || '');
        if (!Number.isFinite(ms)) continue;
        const k = m.thread_id || m.subject;
        yield { id: `${acct}:m:${m.id || i}`, kind: 'message', time: ms, thread: `Reddit PM u/${acct}: ${first.get(k)} (${k})`, author: `${m.from} → ${m.to}`, text: m.body, ref: ref('messages_archive.csv', i) };
      }
    }
  },

  lines(records) {
    return records.filter((r) => r.data).map((r) => ({ ...r.data, ref: { file: r.ref.file } }));
  },
};
