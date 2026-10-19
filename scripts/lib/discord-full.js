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
  return out;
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

module.exports = { loadDiscordFull, discordNames, selectMessages, authorName, render, logTitle, isDm, isSelf };
