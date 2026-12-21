// TikTok (Settings → Account → Download your data, JSON), unzipped into _raw/tiktok/extracted/user_data_tiktok.json.
// Records: posts, comments, DMs, likes, watch history (TikTok exports about five months), searches, follows and
// reposts, shares, favorite videos, followers and LIVEs watched. Handles resolve through meta/aliases.json (platform "TikTok").
// The export's times are UTC; records are filed on the owner's clock. Timeline lines: a line per post and comment, a
// line per DM thread per day ("**TikTok DM: Name** (n messages)"), the day's searches, follows and new followers, and
// one "**TikTok**" line counting the rest.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'tiktok', 'extracted', 'user_data_tiktok.json');
const utc = (s) => (s ? Date.parse(`${String(s).trim().replace(' ', 'T')}Z`) : NaN);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

module.exports = {
  id: 'tiktok',
  name: 'TikTok',
  describe: 'TikTok → Settings → Account → Download your data (JSON); unzip into _raw/tiktok/extracted/',
  folder: 'tiktok/extracted',
  detect: (ctx) => fs.existsSync(file(ctx)),
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: { message: 'thread', comment: 'posts' },

  *read(ctx) {
    const data = JSON.parse(fs.readFileSync(file(ctx), 'utf8'));
    const ref = { file: ctx.rel(file(ctx)) };
    const who = (h) => ctx.aliases.name('TikTok', h || '') || h;
    const rec = (kind, d, i, extra) => (Number.isFinite(utc(d)) ? { id: `${kind}:${i}`, kind, time: utc(d), ref, ...extra } : null);
    const out = [];
    for (const [i, p] of (data.Post?.Posts?.VideoList || []).entries()) out.push(rec('post', p.Date, i, { links: p.Link ? [p.Link] : [] }));
    for (const [i, c] of (data.Comment?.Comments?.CommentsList || []).entries()) out.push(rec('comment', c.date, i, { thread: 'TikTok comment', text: c.comment || '' }));
    for (const [key, msgs] of Object.entries(data['Direct Message']?.['Direct Messages']?.ChatHistory || {})) {
      const m = key.match(/Chat History with (.+?):/i);
      if (!m || !msgs?.length) continue;
      const other = who(m[1]);
      for (const [i, msg] of msgs.entries()) out.push(rec('message', msg.Date, `${m[1]}:${i}`, { thread: `TikTok DM with ${other}`, author: msg.From === m[1] ? other : ctx.config.owner.name, text: msg.Content || '', data: { with: other } }));
    }
    for (const [i, l] of (data['Likes and Favorites']?.['Like List']?.ItemFavoriteList || []).entries()) out.push(rec('like', l.date, i, { links: l.link ? [l.link] : [] }));
    for (const [i, w] of (data['Your Activity']?.['Watch History']?.VideoList || []).entries()) out.push(rec('watch', w.Date, i, { links: w.Link ? [w.Link] : [] }));
    for (const [i, s] of (data['Your Activity']?.Searches?.SearchList || []).entries()) if (s.SearchTerm) out.push(rec('search', s.Date, i, { text: s.SearchTerm }));
    for (const [i, f] of (data['Profile And Settings']?.Following?.Following || []).entries()) {
      if (f.UserName) { const c = who(f.UserName); out.push(rec('follow', f.Date, i, { text: c !== f.UserName ? c : `@${f.UserName}` })); }
    }
    for (const [i, r] of (data['Your Activity']?.Reposts?.RepostList || []).entries()) out.push(rec('repost', r.Date, i, {}));
    for (const [i, s] of (data['Your Activity']?.['Share History']?.ShareHistoryList || []).entries()) out.push(rec('share', s.Date, i, { links: s.Link ? [s.Link] : [], data: { how: s.Method || '' } }));
    for (const [i, f] of (data['Likes and Favorites']?.['Favorite Videos']?.FavoriteVideoList || []).entries()) out.push(rec('favorite', f.Date, i, { links: f.Link ? [f.Link] : [] }));
    for (const [i, f] of (data['Profile And Settings']?.Follower?.FansList || []).entries()) {
      if (f.UserName) { const c = who(f.UserName); out.push(rec('follower', f.Date, i, { text: c !== f.UserName ? c : `@${f.UserName}` })); }
    }
    for (const [id, l] of Object.entries(data['TikTok Live']?.['Watch Live History']?.WatchLiveMap || {})) {
      const t = l.WatchTime || l.Comments?.[0]?.CommentTime;
      if (t) out.push(rec('live', t, id, {}));
    }
    yield* out.filter(Boolean);
  },

  lines(records) {
    const of = (k) => records.filter((r) => r.kind === k);
    const ref = records[0].ref;
    const out = [];
    for (const r of of('post')) out.push({ label: 'TikTok post', time: r.time, text: 'posted a video', ref });
    for (const r of of('comment')) out.push({ label: 'TikTok comment', time: r.time, text: `"${r.text.slice(0, 120)}${r.text.length > 120 ? '…' : ''}"`, ref });
    const dms = new Map();
    for (const r of of('message')) (dms.get(r.data.with) || dms.set(r.data.with, []).get(r.data.with)).push(r);
    for (const [w, xs] of dms) out.push({ label: `TikTok DM: ${w}`, time: Math.min(...xs.map((r) => r.time)), aside: plural(xs.length, 'message'), ref });
    const terms = of('search').map((r) => r.text);
    if (terms.length) out.push({ label: 'TikTok search', text: `${terms.slice(0, 4).map((t) => `"${t}"`).join(', ')}${terms.length > 4 ? ` +${terms.length - 4} more` : ''}`, ref });
    const users = of('follow').map((r) => r.text);
    if (users.length) out.push({ label: 'TikTok follows', text: `${users.slice(0, 8).join(', ')}${users.length > 8 ? ` +${users.length - 8} more` : ''}`, ref });
    const fans = of('follower').map((r) => r.text);
    if (fans.length) out.push({ label: 'TikTok followers', text: `new: ${fans.slice(0, 8).join(', ')}${fans.length > 8 ? ` +${fans.length - 8} more` : ''}`, ref });
    const counts = [['watch', 'watched', 'video'], ['like', 'liked', 'video'], ['repost', 'reposted', 'video'], ['share', 'shared', 'video'], ['favorite', 'saved to favorites', 'video'], ['live', 'watched', 'LIVE']]
      .map(([k, verb, what]) => [verb, of(k).length, what]).filter(([, n]) => n).map(([verb, n, what]) => `${verb} ${plural(n, what)}`);
    if (counts.length) out.push({ label: 'TikTok', text: counts.join(', '), ref });
    return out;
  },
};
