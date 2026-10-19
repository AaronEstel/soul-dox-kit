// Read a Telegram Desktop JSON export (_raw/telegram/result.json) for source-dump.js and the viewer.

const fs = require('fs');
const path = require('path');
const { voiceTag, videoTag } = require('./voice');

// A message's text is a string or a list of strings and { type, text } pieces (links, bold, mentions).
const plain = (t) => (Array.isArray(t) ? t.map((p) => (typeof p === 'string' ? p : p.text || '')).join('') : t || '');

// One readable line: text plus markers for media, replies and forwards.
function messageText(m, byId, root) {
  const bits = [];
  if (m.forwarded_from) bits.push(`[forwarded from ${m.forwarded_from}]`);
  if (m.reply_to_message_id) {
    const r = byId && byId.get(m.reply_to_message_id);
    const quoted = r && plain(r.text).replace(/\s+/g, ' ').slice(0, 80);
    bits.push(quoted ? `[replying to ${r.from || 'message'}: "${quoted}"]` : '[reply]');
  }
  if (m.photo) bits.push('[photo]');
  if (m.media_type === 'sticker') bits.push(`[sticker${m.sticker_emoji ? ' ' + m.sticker_emoji : ''}]`);
  else if (m.media_type === 'voice_message') bits.push(voiceTag(root && m.file && path.join(root, m.file), `[voice message${m.duration_seconds ? `, ${m.duration_seconds}s` : ''}]`));
  else if (m.media_type === 'video_message') bits.push(videoTag(root && m.file && path.join(root, m.file), '[video message]'));
  else if (m.media_type === 'animation') bits.push('[gif]');
  else if (m.media_type === 'video_file') bits.push(videoTag(root && m.file && path.join(root, m.file)));
  else if (m.file && !m.photo) bits.push(`[file${m.file_name ? ': ' + m.file_name : ''}]`);
  if (m.poll) bits.push(`[poll: ${m.poll.question}]`);
  if (m.location_information) bits.push('[location]');
  const text = plain(m.text);
  return [...bits, text].filter(Boolean).join(' ');
}

// [{ name, type, messages: [{ ms, from, text }] }], cached by file size and time.
let memo = { key: '', chats: [] };
function loadTelegram(rawDir) {
  const f = path.join(rawDir, 'telegram', 'result.json');
  if (!fs.existsSync(f)) return [];
  const st = fs.statSync(f);
  const key = `${st.size}:${st.mtimeMs}`;
  if (memo.key === key) return memo.chats;
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  const chats = [];
  for (const c of data.chats?.list || []) {
    if (c.id === 777000) continue; // Telegram's own notifications (login codes)
    const msgs = (c.messages || []).filter((m) => m.type === 'message' && m.date_unixtime);
    if (!msgs.length) continue;
    const byId = new Map(msgs.map((m) => [m.id, m]));
    chats.push({
      name: c.name && c.name !== 'null' ? c.name : 'deleted account',
      type: c.type,
      messages: msgs.map((m) => ({ ms: Number(m.date_unixtime) * 1000, from: m.from || 'deleted account', text: messageText(m, byId, path.join(rawDir, 'telegram')) })),
    });
  }
  memo = { key, chats };
  return chats;
}

module.exports = { loadTelegram, messageText };
