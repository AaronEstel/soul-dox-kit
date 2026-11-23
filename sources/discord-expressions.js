// Discord servers' soundboard sounds, custom emojis and stickers, saved by scripts/fetch-discord-expressions.js
// into _raw/discord/expressions/<server id>/ for the servers in config.discord.expressionServers. One record per
// sound, emoji or sticker, at the moment it was added (from its snowflake id); one line per server per day:
//   **Discord server: Game Night**: soundboard "And they say..." (by Sam); emojis :blep: and :mlem: (by Jo)
// Uploaders resolve through meta/aliases.json (platform Discord), and are "another member" until they do; Discord
// doesn't always say who uploaded one, and then the line names no one.

const fs = require('fs');
const path = require('path');

const ROOT = (ctx) => path.join(ctx.RAW, 'discord', 'expressions');
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');
const KINDS = [
  ['sound', (n) => (n > 1 ? 'soundboard clips' : 'soundboard clip'), (x) => `"${x}"`],
  ['emoji', (n) => (n > 1 ? 'emojis' : 'emoji'), (x) => `:${x}:`],
  ['sticker', (n) => (n > 1 ? 'stickers' : 'sticker'), (x) => `"${x}"`],
];

module.exports = {
  id: 'discord-expressions',
  name: 'Discord server sounds, emojis and stickers',
  describe: 'node scripts/fetch-discord-expressions.js (servers listed in discord.expressionServers; needs DISCORD_TOKEN)',
  folder: 'discord/expressions',
  family: 'discord',
  detect: (ctx) => fs.existsSync(ROOT(ctx)),
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const self = new Set((ctx.config.owner.handles.discord || []).map((h) => h.toLowerCase()));
    for (const gid of fs.readdirSync(ROOT(ctx))) {
      const file = path.join(ROOT(ctx), gid, 'expressions.json');
      if (!fs.existsSync(file)) continue;
      const { server, items } = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const it of items) {
        const u = it.user;
        const by = !u ? null
          : self.has(u.username.toLowerCase()) ? ctx.config.owner.name
          : ctx.aliases.name('Discord', u.username) || 'another member';   // no handle reaches the archive
        yield {
          id: `${gid}:${it.kind}:${it.id}`,
          kind: it.kind,
          time: Date.parse(it.added),
          thread: `Discord server: ${server}`,
          ...(by ? { author: by } : {}),
          attachments: it.file ? [{ path: path.join(ROOT(ctx), gid, it.file), type: it.kind === 'sound' ? 'audio' : 'sticker', label: `[${it.kind}: ${it.name}]` }] : [],
          data: { server, name: it.name, by, gone: it.gone || null },
          ref: { file: ctx.rel(file), locator: `${it.kind} ${it.name}` },
        };
      }
    }
  },

  lines(records) {
    const servers = new Map();
    for (const r of records) (servers.get(r.data.server) || servers.set(r.data.server, []).get(r.data.server)).push(r);
    const out = [];
    for (const [server, rs] of servers) {
      const parts = [];
      for (const [kind, noun, show] of KINDS) {
        const of = rs.filter((r) => r.kind === kind).sort((a, b) => a.time - b.time);
        if (!of.length) continue;
        const byWho = new Map();
        for (const r of of) (byWho.get(r.data.by) || byWho.set(r.data.by, []).get(r.data.by)).push(r);
        const groups = [...byWho].map(([by, xs]) => `${list(xs.map((r) => show(r.data.name) + (r.data.gone ? ' (since removed)' : '')))}${by ? ` (by ${by})` : ''}`);
        parts.push(`${noun(of.length)} ${groups.join('; ')}`);
      }
      out.push({ label: `Discord server: ${server}`, text: `added ${parts.join('; ')}`, ref: rs[0].ref });
    }
    return out;
  },
};
