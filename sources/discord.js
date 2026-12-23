// Discord. Two kinds of file:
//   _raw/discord/extracted/Messages/c<id>/messages.json   the official data export (Settings → Privacy & Safety →
//                                                          Request all of my data): only the owner's own messages
//   _raw/discord/media/<id>/<name> [<id>].json            DiscordChatExporter logs (scripts/export-discord-media.js):
//                                                          both sides, with attachments saved beside them
// The timeline gets one line per channel per day from the official export. source-dump.js and the viewer prefer
// the full logs: DMs whole, group channels only around the owner's own messages (30 minutes either side); the
// official export's messages are shown where no log covers them. Messages the Discord app had cached on this
// computer and messages a bot logged (_raw/discord/extra/, see lib/discord-full.js) fill in the logs: patchy, both
// sides, and never taken as covering a day.

const fs = require('fs');
const path = require('path');
const { isDm, isSelf, authorName, discordNames, addExtras } = require('../scripts/lib/discord-full');

const WINDOW = 30 * 60 * 1000;
const kindOf = (name) => (/\.(ogg|opus|m4a|mp3|wav)$/i.test(name) ? 'voice' : /\.(mp4|mov|webm)$/i.test(name) ? 'video' : /\.gif$/i.test(name) ? 'gif' : /\.(png|jpe?g|webp|heic)$/i.test(name) ? 'photo' : 'file');

// What a log message says, without its attachments
function words(m) {
  let text = (m.content || '').replace(/\s+/g, ' ').trim();
  if (!text && !(m.attachments || []).length && m.stickers?.length) text = `[sticker ${m.stickers[0].name || ''}]`;
  if (!text && !(m.attachments || []).length && m.embeds?.length) text = `[embed ${m.embeds[0].title || m.embeds[0].url || ''}]`;
  if (m.type && m.type !== 'Default' && m.type !== 'Reply') text = `[${m.type}] ${text}`;
  // a call's message, from whoever started it: "Started a call that lasted 90 minutes." Its end says when
  if (m.type === 'Call' && m.callEndedTimestamp && !/lasted/.test(text)) {
    const min = Math.round((Date.parse(m.callEndedTimestamp) - Date.parse(m.timestamp)) / 60e3);
    if (Number.isFinite(min)) text = `[Call] Started a call that lasted ${min} minutes.`;
  }
  return text;
}

// channel id -> { file, log } for every DiscordChatExporter log that parses
function logs(RAW) {
  const dir = path.join(RAW, 'discord', 'media');
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const d of fs.readdirSync(dir)) {
    const sub = path.join(dir, d);
    if (!fs.statSync(sub).isDirectory()) continue;
    for (const f of fs.readdirSync(sub).filter((f) => f.endsWith('.json'))) {
      try {
        const log = JSON.parse(fs.readFileSync(path.join(sub, f), 'utf8'));
        if (log.channel?.id && Array.isArray(log.messages)) out.set(String(log.channel.id), { file: path.join(sub, f), dir: sub, log });
      } catch { /* a few exports were cut off mid-write */ }
    }
  }
  // what the app's cache and the bot's log add: into those logs, and as logs of their own for other channels
  const plain = new Map([...out].map(([id, v]) => [id, v.log]));
  for (const id of addExtras(RAW, plain)) out.set(id, { file: path.join(RAW, 'discord', 'extra'), dir: path.join(RAW, 'discord', 'extra'), log: plain.get(id) });
  return out;
}

module.exports = {
  id: 'discord',
  name: 'Discord',
  describe: 'Settings → Privacy & Safety → Request all of my data; unzip into _raw/discord/extracted/ (and scripts/export-discord-media.js for both sides)',
  folder: 'discord',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'discord')),
  dedupe: 'label',
  dump: 'thread',

  *read(ctx) {
    const dDir = path.join(ctx.RAW, 'discord', 'extracted', 'Messages');
    const index = fs.existsSync(path.join(dDir, 'index.json')) ? JSON.parse(fs.readFileSync(path.join(dDir, 'index.json'), 'utf8')) : {};
    const full = logs(ctx.RAW);
    const names = discordNames(path.join(ctx.DATA, 'meta', 'aliases.json'));
    const official = (id) => ctx.rel(path.join(dDir, `c${id}`, 'messages.json'));

    // the full logs
    for (const [id, { file, dir, log }] of full) {
      const msgs = log.messages.map((m) => ({ m, ms: Date.parse(m.timestamp) })).filter((x) => Number.isFinite(x.ms));
      const mine = msgs.filter((x) => isSelf(x.m)).map((x) => x.ms);
      const near = (ms) => mine.some((t) => Math.abs(t - ms) <= WINDOW);
      const other = log.messages.find((m) => !isSelf(m));
      const title = isDm(log)
        ? `DM with ${other ? authorName(other, names) : log.channel?.name || '?'}`
        : `#${log.channel?.name || '?'} in ${log.guild?.name || '?'}`;
      // the day line's label, as the official export's lines have it, for days that export doesn't cover
      const handle = other?.author?.name;
      const label = isDm(log) ? `Discord DM (${handle ? ctx.aliases.name('Discord', handle) || handle : 'unknown'})` : `Discord (${title})`;
      for (const { m, ms } of msgs) {
        if (!isDm(log) && !near(ms)) continue;   // group channels: only the conversation around the owner's messages
        yield {
          id: `log:${id}:${m.id}`, kind: 'message', time: ms,
          thread: `Discord: ${title} (full log)`, author: authorName(m, names), text: words(m),
          data: { label, channel: id, full: true, mine: isSelf(m) },
          attachments: (m.attachments || []).map((a) => {
            const local = a.url && !/^https?:/.test(a.url) ? path.join(dir, a.url) : null;
            const type = kindOf(a.fileName || a.url || '');
            return { type, ...(local ? { path: local } : {}), ...(type === 'file' ? { label: '[attachment]' } : type === 'voice' ? { label: '[voice message]' } : {}) };
          }),
          ref: { file: ctx.rel(m.extraFile || file), also: [official(id)], locator: `message ${m.id}` },
        };
      }
    }

    // the official export: the owner's own messages, and the timeline's lines
    if (!fs.existsSync(dDir)) return;
    for (const c of fs.readdirSync(dDir).filter((f) => f.startsWith('c'))) {
      const mf = path.join(dDir, c, 'messages.json');
      if (!fs.existsSync(mf)) continue;
      const id = c.slice(1);
      const ch = fs.existsSync(path.join(dDir, c, 'channel.json')) ? JSON.parse(fs.readFileSync(path.join(dDir, c, 'channel.json'), 'utf8')) : {};
      const raw = index[id];
      const dm = ch.type === 'DM' || ch.type === 'GROUP_DM';
      const handle = raw && raw !== 'None' && raw !== 'Unknown channel' ? ((raw.match(/^Direct Message with (.+?)(?:#\d+)?$/) || [])[1] || null) : null;
      const shown = !raw || raw === 'None' || raw === 'Unknown channel' ? null : handle ? ctx.aliases.name('Discord', handle) || handle : raw;
      const label = dm ? `Discord DM (${shown || 'unknown'})` : `Discord (#${ch.name || 'unknown'} in ${ch.guild ? ch.guild.name : 'unknown server'})`;
      const lg = full.get(id);
      // a full log covers up to its export; cached and bot-logged messages cover only themselves
      const coveredUntil = lg && !lg.log.extraOnly ? Date.parse(lg.log.exportedAt || lg.log.messages.filter((m) => !m.extra).at(-1)?.timestamp || 0) : 0;
      const extraIds = lg ? new Set(lg.log.messages.filter((m) => m.extra).map((m) => String(m.id))) : new Set();
      for (const [i, m] of JSON.parse(fs.readFileSync(mf, 'utf8')).entries()) {
        if (!m.Timestamp) continue;
        const ms = Date.parse(`${m.Timestamp.replace(' ', 'T')}Z`);
        yield {
          id: `export:${id}:${m.ID || i}`, kind: 'message', time: ms,
          thread: `Discord: ${raw || (ch.guild ? `#${ch.name} in ${ch.guild.name}` : `DM ${id}`)} (${c})`,
          author: ctx.config.owner.name, text: m.Contents || '',
          attachments: m.Attachments ? [{ type: 'file', label: '[attachment]' }] : [],
          shadowed: ms <= coveredUntil || extraIds.has(String(m.ID)),   // the full log has it, with both sides
          data: { label, channel: id },
          ref: { file: ctx.rel(mf), locator: `message ${m.ID || i + 1}` },
        };
      }
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) if (r.data?.label) (by.get(r.data.channel) || by.set(r.data.channel, []).get(r.data.channel)).push(r);
    const n = (k, one) => `${k} ${k === 1 ? one : `${one}s`}`;
    const out = [];
    for (const all of by.values()) {
      // the official export's count of the owner's messages where it has the day; else the full log's, which
      // covers channels and days after the package was made (voice-channel side-chats, refreshed weekly)
      const rs = all.filter((r) => !r.data.full);
      if (rs.length) { out.push({ label: rs[0].data.label, text: n(rs.length, 'message'), ref: { file: rs[0].ref.file } }); continue; }
      const mine = all.filter((r) => r.data.mine).length, theirs = all.length - mine;
      out.push({ label: all[0].data.label, text: mine ? `${n(mine, 'message')}${theirs ? ` (${theirs} from others)` : ''}` : `${n(theirs, 'message')} from others`, ref: { file: all[0].ref.file } });
    }
    return out;
  },
};
