#!/usr/bin/env node
// What the Discord app on this computer has cached of conversations: the lists of messages it fetched when a
// channel or DM was opened, both sides, which stay in its browser cache (Chromium's, under the app's data folder)
// until the same list is fetched again. This reads them and adds the messages not saved before to
// _raw/discord/extra/cache.jsonl, where the Discord readers find them (lib/discord-full.js).
//
// It asks Discord nothing: it only reads files the app already wrote on this disk. It is patchy by nature. The app
// fetches a channel's last dozen or so messages when the channel is opened (more when scrolling back), and what
// arrives while a chat is open comes another way and is never cached. So this gets the tail of each conversation
// opened since the last run, not all of it; run daily, something of most conversations.
//
// Folders read: config.discord.cacheDirs, else the desktop app's usual place (stable, PTB and Canary).
// Usage: node scripts/snapshot-discord-cache.js [--dry] [--no-read]

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');

const OUT = path.join(RAW, 'discord', 'extra', 'cache.jsonl');
const dry = process.argv.includes('--dry');

function cacheDirs() {
  const given = (config.discord || {}).cacheDirs;
  if (given && given.length) return given;
  const base = process.platform === 'win32' ? process.env.APPDATA : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.config');
  return ['discord', 'discordptb', 'discordcanary'].map((n) => path.join(base || '', n, 'Cache', 'Cache_Data'));
}

// Chromium's block-file cache: data_1 holds the entries (256-byte blocks after an 8 KB header), each with its key
// (the URL) and where its streams are: stream 1 is the response body, in a block file or a file of its own.
function* cachedBodies(dir, wanted) {
  const files = new Map();
  const file = (n) => { if (!files.has(n)) { try { files.set(n, fs.readFileSync(path.join(dir, n))); } catch { files.set(n, null); } } return files.get(n); };
  const BLOCK = { 2: 256, 3: 1024, 4: 4096 };
  const stream = (addr, size) => {
    if (!(addr & 0x80000000) || size <= 0) return null;
    const type = (addr >>> 28) & 7;
    if (type === 0) { const f = file(`f_${(addr & 0x0fffffff).toString(16).padStart(6, '0')}`); return f ? f.subarray(0, size) : null; }
    const bs = BLOCK[type], f = bs && file(`data_${(addr >>> 16) & 0xff}`);
    if (!f) return null;
    const off = 8192 + (addr & 0xffff) * bs;
    return off + size <= f.length ? f.subarray(off, off + size) : null;
  };
  const d1 = file('data_1');
  if (!d1) return;
  for (let off = 8192; off + 256 <= d1.length; off += 256) {
    const keyLen = d1.readInt32LE(off + 32);
    if (keyLen <= 0 || keyLen > 928 || d1.readUInt32LE(off + 36) || off + 96 + keyLen > d1.length) continue;   // a key too long for the entry is kept elsewhere: not these
    const m = d1.toString('latin1', off + 96, off + 96 + keyLen).match(wanted);
    if (!m) continue;
    const body = stream(d1.readUInt32LE(off + 60), d1.readInt32LE(off + 44));
    if (body) yield { match: m, body };
  }
}
// a response body as it was received: compressed one way or another, or plain
function json(body) {
  for (const f of [zlib.zstdDecompressSync, zlib.brotliDecompressSync, zlib.gunzipSync, (b) => b]) {
    if (!f) continue;
    try { return JSON.parse(f(body).toString('utf8')); } catch { /* not this one */ }
  }
  return null;
}

// Discord's message types, by the names the other logs use
const TYPES = { 0: 'Default', 1: 'RecipientAdd', 2: 'RecipientRemove', 3: 'Call', 4: 'ChannelNameChange', 5: 'ChannelIconChange', 6: 'ChannelPinnedMessage', 7: 'GuildMemberJoin', 18: 'ThreadCreated', 19: 'Reply', 20: 'ApplicationCommand', 21: 'ThreadStarterMessage' };
// a message as Discord's API gives it -> as the full logs (DiscordChatExporter's) have one
const fromApi = (m) => ({
  id: String(m.id), type: TYPES[m.type] || `Type${m.type}`, timestamp: m.timestamp, timestampEdited: m.edited_timestamp || null,
  callEndedTimestamp: (m.call && m.call.ended_timestamp) || null, content: m.content || '',
  author: { id: String(m.author.id), name: m.author.username, nickname: m.author.global_name || m.author.username, isBot: !!m.author.bot },
  attachments: (m.attachments || []).map((a) => ({ id: String(a.id), url: a.url, fileName: a.filename })),
  stickers: (m.sticker_items || []).map((s) => ({ id: String(s.id), name: s.name })),
  embeds: (m.embeds || []).map((e) => ({ title: e.title || null, url: e.url || null })),
  reference: m.message_reference && m.message_reference.message_id ? { messageId: String(m.message_reference.message_id) } : null,
});

const had = new Set();
if (fs.existsSync(OUT)) for (const l of fs.readFileSync(OUT, 'utf8').split('\n')) if (l) { const r = JSON.parse(l); had.add(`${r.message.id}:${r.message.timestampEdited || ''}`); }

const at = new Date().toISOString(), rows = [], channels = new Set();
let lists = 0, dirs = 0;
for (const dir of cacheDirs()) {
  if (!fs.existsSync(path.join(dir, 'data_1'))) continue;
  dirs++;
  for (const { match, body } of cachedBodies(dir, /https:\/\/(?:ptb\.|canary\.)?discord\.com\/api\/v\d+\/channels\/(\d+)\/messages(?:\?\S*)?$/)) {
    const list = json(body);
    if (!Array.isArray(list)) continue;
    lists++;
    for (const m of list) {
      if (!m || !m.id || !m.author || !m.timestamp || String(m.channel_id || match[1]) !== match[1]) continue;
      const key = `${m.id}:${m.edited_timestamp || ''}`;
      if (had.has(key)) continue;
      had.add(key);
      channels.add(match[1]);
      rows.push({ via: 'cache', at, channel: { id: match[1] }, message: fromApi(m) });
    }
  }
}
if (!dirs) { console.log('Discord cache: no Discord app cache on this computer (config.discord.cacheDirs names other places)'); process.exit(0); }
rows.sort((a, b) => (a.message.timestamp < b.message.timestamp ? -1 : 1));
if (dry) { console.log(`Discord cache: ${lists} message lists cached; ${rows.length} messages not saved before, in ${channels.size} channels. Nothing was saved (--dry).`); process.exit(0); }
if (rows.length) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.appendFileSync(OUT, rows.map((r) => `${JSON.stringify(r)}\n`).join('')); }
console.log(`Discord cache: ${lists} message lists cached; ${rows.length} new messages in ${channels.size} channels saved to _raw/discord/extra/cache.jsonl`);
if (rows.length && !process.argv.includes('--no-read')) spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'discord'], { stdio: 'inherit' });
