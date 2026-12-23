// Full Discord chat logs (both sides of each conversation), exported with DiscordChatExporter
// by scripts/export-discord-media.js into _raw/discord/media/<channelId>/<name> [<id>].json.
// The official Discord data export only holds the owner's own messages, so readers should prefer
// these logs where they exist. They end on the date the exporter last ran.

const fs = require('fs');
const path = require('path');
const config = require('./config');
const { voiceTag } = require('./voice');

const SELF = new Set((config.owner.handles.discord || []).map(h => h.toLowerCase()));

// channelId -> parsed DiscordChatExporter JSON ({ guild, channel, messages })
function loadDiscordFull(RAW) {
  const dir = path.join(RAW, 'discord/media');
  const out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const d of fs.readdirSync(dir)) {
    const sub = path.join(dir, d);
    if (!fs.statSync(sub).isDirectory()) continue;
    for (const f of fs.readdirSync(sub).filter(f => f.endsWith('.json'))) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(sub, f), 'utf8'));
        if (!j.channel?.id || !Array.isArray(j.messages)) continue;
        // attachments are saved beside the log; keep their full paths for transcripts of voice messages
        for (const m of j.messages) for (const a of m.attachments || []) if (a.url && !/^https?:/.test(a.url)) a.file = path.join(sub, a.url);
        out.set(String(j.channel.id), j);
      } catch { /* a few exports were cut off mid-write; skip them */ }
    }
  }
  addExtras(RAW, out);
  return out;
}

// Messages that came some other way than a full log, both sides of them: what the Discord app on this computer had
// cached (scripts/snapshot-discord-cache.js) and what a bot logged in the servers it sits in (discord_voice_bot.py),
// a JSON line each in _raw/discord/extra/*.jsonl: { via, channel: { id, name?, type? }, guild?: { name }, message },
// the message shaped as the full logs have one. They are patchy, so they add to the logs and replace nothing:
// a channel's log gets the messages it lacks (marked m.extra, with the file they came from in m.extraFile), and a
// channel with no log gets one made of them (log.extraOnly). What kind of channel a cached message is from, the
// cache doesn't say: that comes from the official export's channel.json, and a channel it doesn't know is taken for
// a server channel, of which readers keep only what's near the owner's own messages.
// logs: channel id -> log, added to in place. -> the ids of the channels that got a log made here
function addExtras(RAW, logs) {
  const dir = path.join(RAW, 'discord', 'extra'), made = new Set();
  if (!fs.existsSync(dir)) return made;
  const byChannel = new Map();
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!line) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }   // a line cut off while the bot was writing it
      if (!r.message || !r.message.id || !r.channel || !r.channel.id) continue;
      const c = byChannel.get(String(r.channel.id)) || byChannel.set(String(r.channel.id), { msgs: new Map(), channel: {}, guild: null }).get(String(r.channel.id));
      c.msgs.set(String(r.message.id), { ...r.message, extra: r.via || 'extra', extraFile: path.join(dir, f) });   // a later line (an edit) stands
      if (r.channel.name || r.channel.type) c.channel = { ...c.channel, ...r.channel };
      if (r.guild) c.guild = r.guild;
    }
  }
  for (const [id, c] of byChannel) {
    let log = logs.get(id);
    if (!log) {
      let ch = {};
      try { ch = JSON.parse(fs.readFileSync(path.join(RAW, 'discord', 'extracted', 'Messages', `c${id}`, 'channel.json'), 'utf8')); } catch { /* not in the official export */ }
      const dm = ch.type === 'DM' || ch.type === 'GROUP_DM';
      log = { extraOnly: true, guild: { name: dm ? 'Direct Messages' : (c.guild && c.guild.name) || (ch.guild && ch.guild.name) || 'a server' },
        channel: { id, type: dm ? 'DirectTextChat' : c.channel.type || 'GuildTextChat', name: c.channel.name || ch.name || (dm ? '' : `channel ${id.slice(-4)}`) }, messages: [] };
      logs.set(id, log);
      made.add(id);
    }
    const has = new Set(log.messages.filter((m) => !m.extra).map((m) => String(m.id)));
    const add = [...c.msgs.values()].filter((m) => !has.has(String(m.id)));
    if (add.length) log.messages = [...log.messages, ...add].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  }
  return made;
}

// Discord username (lowercased) -> canonical name, from meta/aliases.json
function discordNames(aliasesPath) {
  const map = new Map();
  let aliases = {};
  try { aliases = JSON.parse(fs.readFileSync(aliasesPath, 'utf8')); } catch { return map; }
  for (const e of Object.values(aliases)) {
    for (const a of e.aliases || []) {
      if (a.name && /^Discord/i.test(a.platform || '')) map.set(a.name.toLowerCase(), e.canonical);
    }
  }
  return map;
}

const isDm = log => /^Direct/i.test(log.channel?.type || '') || log.guild?.name === 'Direct Messages';
const isSelf = m => SELF.has((m.author?.name || '').toLowerCase());

function authorName(m, names) {
  if (isSelf(m)) return config.owner.name;
  const u = (m.author?.name || '').toLowerCase();
  return names.get(u) || m.author?.nickname || m.author?.name || '?';
}

function render(m) {
  let text = (m.content || '').replace(/\s+/g, ' ').trim();
  const voice = (m.attachments || []).filter((a) => /\.(ogg|opus|m4a)$/i.test(a.fileName || a.url || ''));
  const other = (m.attachments || []).length - voice.length;
  for (const a of voice) text += ` ${voiceTag(a.file, '[voice message]')}`;
  if (other) text += ` [${other > 1 ? `${other} attachments` : 'attachment'}]`;
  if (!text && m.stickers?.length) text = `[sticker ${m.stickers[0].name || ''}]`;
  if (!text && m.embeds?.length) text = `[embed ${m.embeds[0].title || m.embeds[0].url || ''}]`;
  if (m.type && m.type !== 'Default' && m.type !== 'Reply') text = `[${m.type}] ${text}`;
  return text;
}

// Messages from one log that fall in [start, end). DMs keep everything; in group channels
// only the conversation within `windowMin` minutes of one of the owner's own messages is kept.
function selectMessages(log, inRange, windowMin = 30) {
  const all = log.messages.map(m => ({ m, ms: Date.parse(m.timestamp) })).filter(x => inRange(x.ms));
  if (!all.length || isDm(log)) return all;
  const mine = all.filter(x => isSelf(x.m)).map(x => x.ms);
  if (!mine.length) return [];
  const W = windowMin * 60 * 1000;
  let i = 0;
  return all.filter(x => {
    while (i < mine.length - 1 && mine[i + 1] <= x.ms) i++;
    return Math.abs(mine[i] - x.ms) <= W || (i + 1 < mine.length && Math.abs(mine[i + 1] - x.ms) <= W);
  });
}

function logTitle(log, names) {
  if (isDm(log)) {
    const other = log.messages.find(m => !isSelf(m));
    return `DM with ${other ? authorName(other, names) : log.channel?.name || '?'}`;
  }
  return `#${log.channel?.name || '?'} in ${log.guild?.name || '?'}`;
}

module.exports = { addExtras, loadDiscordFull, discordNames, selectMessages, authorName, render, logTitle, isDm, isSelf };
