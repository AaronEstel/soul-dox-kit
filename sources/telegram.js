// Telegram Desktop's export: Settings → Advanced → Export Telegram data, "Machine-readable JSON", into
// _raw/telegram/ (result.json beside the chats/ folder of media). One record per message; the timeline gets one
// line per chat per day ("Telegram: Sam: 7 messages"), and source-dump.js prints the conversations.

const fs = require('fs');
const path = require('path');

const SERVICE = 777000;   // Telegram's own notifications (login codes): not a conversation
const file = (ctx) => path.join(ctx.RAW, 'telegram', 'result.json');

// A message's text is a string or a list of strings and { type, text } pieces (links, bold, mentions).
const plain = (t) => (Array.isArray(t) ? t.map((p) => (typeof p === 'string' ? p : p.text || '')).join('') : t || '');

// Photos, stickers, voice notes and files; the kit shows each with its transcript or caption when there is one.
function attachments(m, root) {
  const at = (p) => p && !/^\(File not included/.test(p) ? path.join(root, p) : null;
  const out = [];
  if (m.photo) out.push({ type: 'photo', path: at(m.photo) });
  if (m.media_type === 'sticker') out.push({ type: 'sticker', path: at(m.file), label: `[sticker${m.sticker_emoji ? ` ${m.sticker_emoji}` : ''}]` });
  else if (m.media_type === 'voice_message') out.push({ type: 'voice', path: at(m.file), label: `[voice message${m.duration_seconds ? `, ${m.duration_seconds}s` : ''}]` });
  else if (m.media_type === 'video_message') out.push({ type: 'video_message', path: at(m.file) });
  else if (m.media_type === 'animation') out.push({ type: 'gif', path: at(m.file) });
  else if (m.media_type === 'video_file') out.push({ type: 'video', path: at(m.file) });
  else if (m.file && !m.photo) out.push({ type: 'file', path: at(m.file), label: `[file${m.file_name ? `: ${m.file_name}` : ''}]` });
  return out.map((a) => (a.path ? a : (({ path: _, ...rest }) => rest)(a)));
}

// What the message says, with forwards, replies, polls and places marked
function words(m, byId) {
  const bits = [];
  if (m.forwarded_from) bits.push(`[forwarded from ${m.forwarded_from}]`);
  if (m.reply_to_message_id) {
    const r = byId.get(m.reply_to_message_id);
    const quoted = r && plain(r.text).replace(/\s+/g, ' ').slice(0, 80);
    bits.push(quoted ? `[replying to ${r.from || 'message'}: "${quoted}"]` : '[reply]');
  }
  if (m.poll) bits.push(`[poll: ${m.poll.question}]`);
  if (m.location_information) bits.push('[location]');
  return [...bits, plain(m.text)].filter(Boolean).join(' ');
}

module.exports = {
  id: 'telegram',
  name: 'Telegram',
  describe: 'Telegram Desktop → Settings → Advanced → Export Telegram data (Machine-readable JSON); unzip into _raw/telegram/',
  folder: 'telegram',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'label',
  dump: 'thread',

  *read(ctx) {
    const root = path.dirname(file(ctx));
    const data = JSON.parse(fs.readFileSync(file(ctx), 'utf8'));
    for (const c of data.chats?.list || []) {
      if (c.id === SERVICE) continue;
      const msgs = (c.messages || []).filter((m) => m.type === 'message' && m.date_unixtime);
      const byId = new Map(msgs.map((m) => [m.id, m]));
      const thread = `Telegram: ${c.name && c.name !== 'null' ? c.name : 'deleted account'}`;
      for (const m of msgs) {
        yield {
          id: `${c.id}:${m.id}`,
          kind: 'message',
          time: Number(m.date_unixtime) * 1000,
          thread,
          author: m.from || 'deleted account',
          text: words(m, byId),
          attachments: attachments(m, root),
          links: (Array.isArray(m.text) ? m.text : []).filter((p) => p && p.type === 'text_link' && p.href).map((p) => p.href),
          ref: { file: ctx.rel(file(ctx)), locator: `chat ${c.id}, message ${m.id}` },
        };
      }
    }
  },

  lines(records) {
    const byThread = new Map();
    for (const r of records) (byThread.get(r.thread) || byThread.set(r.thread, []).get(r.thread)).push(r);
    return [...byThread].map(([thread, rs]) => ({ label: thread, text: `${rs.length} ${rs.length === 1 ? 'message' : 'messages'}`, ref: { file: rs[0].ref.file } }));
  },
};
