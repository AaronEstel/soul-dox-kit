// DeviantArt: the account export (_raw/deviantart/<username>-data-export.json, for username changes) and the API
// fetch results (_raw/deviantart/api/gallery.json: the owner's own deviations). The owner's handle is
// config.owner.handles.deviantart. Favorites aren't on the timeline: the API dates them by the deviation, not the
// favorite. Timeline: a line a day for posted deviations, and one per username change. Comments under the owner's
// deviations (api/comments/*.json) make a line a day and read as a thread a deviation in source-dump.js.

const fs = require('fs');
const path = require('path');

module.exports = {
  id: 'deviantart',
  name: 'DeviantArt',
  describe: "deviantart.com → Settings → Account → Download your data, saved as _raw/deviantart/<username>-data-export.json, plus the API's gallery in _raw/deviantart/api/",
  folder: 'deviantart',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'deviantart')),
  dedupe: 'label',
  dump: { comment: 'thread' },

  *read(ctx) {
    const user = (ctx.config.owner.handles || {}).deviantart || '';
    const dir = path.join(ctx.RAW, 'deviantart');
    const acct = path.join(dir, `${user.toLowerCase()}-data-export.json`);
    if (fs.existsSync(acct)) {
      for (const [i, p] of (JSON.parse(fs.readFileSync(acct, 'utf8'))['Previous username'] || []).entries()) {
        yield { id: `rename:${i}`, kind: 'rename', day: p.changed.slice(0, 10), text: `username changed from \`${p.username}\` → \`${user}\``, data: { user }, ref: { file: ctx.rel(acct) } };
      }
    }
    const gallery = path.join(dir, 'api', 'gallery.json');
    if (fs.existsSync(gallery)) {
      for (const d of JSON.parse(fs.readFileSync(gallery, 'utf8'))) {
        if (!d.published_time || d.is_deleted) continue;
        yield { id: `dev:${d.deviationid || d.url}`, kind: 'deviation', time: parseInt(d.published_time, 10) * 1000, text: d.title, links: d.url ? [d.url] : [],
          data: { user }, ref: { file: 'DeviantArt API' } };   // as the timeline has always cited it
      }
    }
    // comments under the owner's deviations (api/comments/<deviationid>.json, from fetch-deviantart.js)
    const cdir = path.join(dir, 'api', 'comments');
    if (fs.existsSync(cdir)) for (const f of fs.readdirSync(cdir).filter((f) => f.endsWith('.json'))) {
      let j; try { j = JSON.parse(fs.readFileSync(path.join(cdir, f), 'utf8')); } catch { continue; }
      const title = j.deviation?.title || 'a deviation';
      for (const c of j.comments || j.thread || []) {
        const time = Date.parse(c.posted || ''), who = c.user?.username || 'someone';
        if (!Number.isFinite(time) || c.hidden) continue;
        const text = (c.body || '').replace(/<video[\s\S]*?<\/video>|<img[^>]*>/gi, ' [gif] ').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
        const mine = who.toLowerCase() === user.toLowerCase();
        yield { id: `comment:${c.commentid}`, kind: 'comment', time, thread: `DeviantArt: comments on "${title}"`, author: mine ? ctx.config.owner.name : who, people: mine ? [] : [who],
          text, links: j.deviation?.url ? [j.deviation.url] : [], data: { title, who, mine }, ref: { file: ctx.rel(path.join(cdir, f)) } };
      }
    }
  },

  lines(records) {
    const out = records.filter((r) => r.kind === 'rename').map((r) => ({ label: 'DeviantArt', text: r.text, ref: r.ref }));
    const devs = records.filter((r) => r.kind === 'deviation');
    if (devs.length) {
      const n = devs.length;
      out.push({ label: `DeviantArt (${devs[0].data.user})`, text: `posted ${n} deviation${n !== 1 ? 's' : ''} — ${devs.slice(0, 3).map((d) => `"${d.text}"`).join(', ')}${n > 3 ? ` +${n - 3} more` : ''}`, ref: devs[0].ref });
    }
    const cs = records.filter((r) => r.kind === 'comment').sort((a, b) => a.time - b.time);
    if (cs.length) {
      const theirs = cs.filter((r) => !r.data.mine), mine = cs.length - theirs.length;
      const by = new Map();
      for (const r of theirs) { const k = r.data.who; (by.get(k) || by.set(k, new Set()).get(k)).add(r.data.title); }
      const parts = [...by.entries()].slice(0, 6).map(([who, titles]) => `${who} on ${[...titles].slice(0, 3).map((t) => `"${t}"`).join(', ')}${titles.size > 3 ? ` +${titles.size - 3} more` : ''}`);
      if (by.size > 6) parts.push(`${by.size - 6} others`);
      if (mine) parts.push(`${mine} repl${mine === 1 ? 'y' : 'ies'} of his own`);
      out.push({ label: 'DeviantArt comments', aside: `${cs.length}`, text: parts.join('; '), ref: cs[0].ref });
    }
    return out;
  },
};
