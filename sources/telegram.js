// Telegram Desktop's export: Settings → Advanced → Export Telegram data, "Machine-readable JSON", into
// _raw/telegram/ (result.json beside the chats/ folder of media). One record per message; the timeline gets one
// line per chat per day ("Telegram: Sam: 7 messages"), and source-dump.js prints the conversations.

const fs = require('fs');
const path = require('path');
const { messageText } = require('../scripts/lib/telegram');

const SERVICE = 777000;   // Telegram's own notifications (login codes): not a conversation
const file = (ctx) => path.join(ctx.RAW, 'telegram', 'result.json');

module.exports = {
  id: 'telegram',
  name: 'Telegram',
  describe: 'Telegram Desktop → Settings → Advanced → Export Telegram data (Machine-readable JSON); unzip into _raw/telegram/',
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
          text: messageText(m, byId, root),
          attachments: m.file ? [{ path: path.join(root, m.file), type: m.media_type || (m.photo ? 'photo' : 'file') }] : [],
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
