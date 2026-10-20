// DeviantArt: the account export (_raw/deviantart/<username>-data-export.json, for username changes) and the API
// fetch results (_raw/deviantart/api/gallery.json: the owner's own deviations). The owner's handle is
// config.owner.handles.deviantart. Favorites aren't on the timeline: the API dates them by the deviation, not the
// favorite. Timeline: a line a day for posted deviations, and one per username change.

const fs = require('fs');
const path = require('path');

module.exports = {
  id: 'deviantart',
  name: 'DeviantArt',
  describe: "deviantart.com → Settings → Account → Download your data, saved as _raw/deviantart/<username>-data-export.json, plus the API's gallery in _raw/deviantart/api/",
  folder: 'deviantart',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'deviantart')),
  dedupe: 'label',
  dump: false,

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
  },

  lines(records) {
    const out = records.filter((r) => r.kind === 'rename').map((r) => ({ label: 'DeviantArt', text: r.text, ref: r.ref }));
    const devs = records.filter((r) => r.kind === 'deviation');
    if (devs.length) {
      const n = devs.length;
      out.push({ label: `DeviantArt (${devs[0].data.user})`, text: `posted ${n} deviation${n !== 1 ? 's' : ''} — ${devs.slice(0, 3).map((d) => `"${d.text}"`).join(', ')}${n > 3 ? ` +${n - 3} more` : ''}`, ref: devs[0].ref });
    }
    return out;
  },
};
