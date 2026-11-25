// Discord beyond the owner's own messages: the app being opened, servers and DMs looked at, reactions added and
// servers joined, which scripts/parse-discord-activity.js saves out of the data package's analytics events into
// _raw/discord/activity.json. Many days on Discord have no message of the owner's; this is what the package says of
// them. One line a day, and one for a server joined:
//   **Discord activity**: opened on the phone and PC; looked at Game Night and Book Club; DMs with Sam; 3 reactions (😂, ❤️)
//   **Discord**: joined Game Night
// Purchases (Nitro, shop items) come from Account/user_data_exports/discord_billing/payments.json, a line each.
// Server and channel names come from the package's Servers/ and Messages/ indexes; a DM's name resolves through
// meta/aliases.json (platform Discord), and is the handle when it doesn't.

const fs = require('fs');
const path = require('path');

const FILE = (ctx) => path.join(ctx.RAW, 'discord', 'activity.json');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const list = (xs, max = 6) => { const u = [...new Set(xs)]; const shown = u.slice(0, max); const s = shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] || ''; return u.length > max ? `${shown.join(', ')} and ${u.length - max} more` : s; };

function names(ctx) {
  const ex = path.join(ctx.RAW, 'discord', 'extracted');
  const guilds = readJson(path.join(ex, 'Servers', 'index.json')) || {};
  const dms = {}, inGuild = {};
  for (const [id, name] of Object.entries(readJson(path.join(ex, 'Messages', 'index.json')) || {})) {
    if (!name) continue;
    const dm = name.match(/^Direct Message with (.+?)(#\d+)?$/);
    if (dm) dms[id] = dm[1];
    else { const m = name.match(/^(.*) in (.+)$/); if (m) inGuild[id] = m[2]; }
  }
  return { guilds, dms, inGuild };
}

module.exports = {
  id: 'discord-activity',
  name: 'Discord: days in the app',
  describe: "Discord's data package (Activity/analytics), via node scripts/parse-discord-activity.js",
  folder: 'discord',
  family: 'discord',
  detect: (ctx) => fs.existsSync(FILE(ctx)),
  dedupe: 'label',
  dump: false,
  viewer: false,

  *read(ctx) {
    const a = readJson(FILE(ctx)) || {};
    const n = names(ctx);
    const self = new Set((ctx.config.owner.handles.discord || []).map((h) => h.toLowerCase()));
    const ref = { file: ctx.rel(FILE(ctx)) };
    const server = (g) => n.guilds[g] || null;
    const dm = (c) => { const h = n.dms[c]; return h && !self.has(h.toLowerCase()) ? ctx.aliases.name('Discord', h) || h : null; };
    // one record per hour and thing: the package logs every tap
    const seen = new Set();
    const once = (id) => (seen.has(id) ? false : (seen.add(id), true));
    const hour = (ms) => Math.floor(ms / 3600e3);
    for (const [ms, device] of a.opens || []) if (once(`open:${hour(ms)}:${device}`)) yield { id: `open:${hour(ms)}:${device}`, kind: 'open', time: ms, text: '', data: { device }, ref };
    for (const [ms, g] of a.servers || []) { const name = server(g); if (name && once(`server:${hour(ms)}:${g}`)) yield { id: `server:${hour(ms)}:${g}`, kind: 'server', time: ms, text: '', data: { name }, ref }; }
    for (const [ms, c, g] of a.channels || []) {
      const person = !g && dm(c), name = g ? server(g) : null;
      if (person && once(`dm:${hour(ms)}:${c}`)) yield { id: `dm:${hour(ms)}:${c}`, kind: 'dm', time: ms, text: '', data: { name: person }, ref };
      else if (name && once(`server:${hour(ms)}:${g}`)) yield { id: `server:${hour(ms)}:${g}`, kind: 'server', time: ms, text: '', data: { name }, ref };
    }
    for (const [ms, c, g, emoji] of a.reactions || []) if (once(`reaction:${ms}:${c}:${emoji}`)) yield { id: `reaction:${ms}:${c}:${emoji}`, kind: 'reaction', time: ms, text: emoji || '', data: { where: g ? server(g) : dm(c) }, ref };
    const joined = new Set();
    for (const [ms, g] of a.joins || []) {
      const name = server(g);
      if (!name || joined.has(g)) continue;   // an invite accepted and the join it led to are one joining; a later rejoin isn't told apart
      joined.add(g);
      yield { id: `join:${g}`, kind: 'join', time: ms, text: '', data: { name }, ref };
    }
    // purchases: Nitro and shop items (Account/user_data_exports/discord_billing/payments.json)
    const pf = path.join(ctx.RAW, 'discord', 'extracted', 'Account', 'user_data_exports', 'discord_billing', 'payments.json');
    if (fs.existsSync(pf)) {
      let p = []; try { p = JSON.parse(fs.readFileSync(pf, 'utf8')); } catch { /* unreadable */ }
      for (const x of Array.isArray(p) ? p : Object.values(p).find(Array.isArray) || []) {
        const t = Date.parse(x.created_at || '');
        if (!Number.isFinite(t) || !x.description) continue;
        const refunded = x.amount_refunded && x.amount_refunded >= x.amount;
        yield { id: `payment:${x.id}`, kind: 'payment', time: t, text: x.description, data: { usd: (x.amount || 0) / 100, refunded, failed: x.status !== 1 }, ref: { file: ctx.rel(pf) } };
      }
    }
  },

  lines(records) {
    const out = [];
    const of = (kind) => records.filter((r) => r.kind === kind);
    const parts = [];
    const devices = [...new Set(of('open').map((r) => r.data.device).filter(Boolean))].sort((a, b) => ['phone', 'PC', 'web'].indexOf(a) - ['phone', 'PC', 'web'].indexOf(b));
    if (of('open').length) parts.push(devices.length ? `opened on ${list(devices.map((d) => (d === 'phone' ? 'the phone' : d === 'web' ? 'the web' : d)))}` : 'opened');
    const count = (rs) => { const m = new Map(); for (const r of rs) m.set(r.data.name, (m.get(r.data.name) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]).map(([k]) => k); };
    if (of('server').length) parts.push(`looked at ${list(count(of('server')))}`);
    if (of('dm').length) parts.push(`DMs with ${list(count(of('dm')))}`);
    const reacts = of('reaction');
    if (reacts.length) parts.push(`${reacts.length} ${reacts.length === 1 ? 'reaction' : 'reactions'}${reacts.some((r) => r.text) ? ` (${[...new Set(reacts.map((r) => r.text).filter(Boolean))].slice(0, 6).join(', ')})` : ''}`);
    if (parts.length) out.push({ label: 'Discord activity', text: parts.join('; '), ref: records[0].ref });
    const joins = of('join');
    if (joins.length) out.push({ label: 'Discord', text: `joined ${list(joins.map((r) => r.data.name))}`, ref: joins[0].ref });
    for (const r of of('payment')) out.push({ label: 'Discord purchase', text: `${r.text} ($${r.data.usd.toFixed(2)})${r.data.refunded ? ', refunded' : r.data.failed ? ', not completed' : ''}`, ref: r.ref });
    return out;
  },
};
