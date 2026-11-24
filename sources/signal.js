// Signal, from the Android app's on-device backup, which scripts/parse-signal.js opens with the recovery key
// (SIGNAL_KEY in .env) and saves as _raw/signal/messages.json: each chat's name and messages. One record per
// message; the timeline gets one "Signal: Name" line per chat per day, and source-dump.js prints the conversations.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'signal', 'messages.json');

module.exports = {
  id: 'signal',
  name: 'Signal',
  describe: "Signal → Settings → Backups → On-device backups; copy SignalBackups/ into _raw/signal/, put the recovery key in .env as SIGNAL_KEY, then node scripts/parse-signal.js",
  folder: 'signal',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'label',
  dump: 'thread',
  viewer: false,

  *read(ctx) {
    const data = JSON.parse(fs.readFileSync(file(ctx), 'utf8'));
    for (const c of data.chats || []) {
      const thread = `Signal: ${c.name}`;
      for (const [i, m] of (c.messages || []).entries()) {
        if (!m.time) continue;
        const reacts = (m.reactions || []).length ? ` (${m.reactions.join(', ')})` : '';
        yield {
          id: `${c.id}:${m.time}:${i}`, kind: 'message', time: m.time, thread,
          author: m.mine ? ctx.config.owner.name : m.from || c.name,
          text: `${m.text || ''}${reacts}`.trim(),
          attachments: Array.from({ length: m.attachments || 0 }, () => ({ type: 'file', label: '[attachment]' })),
          ref: { file: ctx.rel(file(ctx)), locator: `chat ${c.id}` },
        };
      }
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) (by.get(r.thread) || by.set(r.thread, []).get(r.thread)).push(r);
    return [...by].map(([thread, rs]) => ({ label: thread, text: `${rs.length} ${rs.length === 1 ? 'message' : 'messages'}`, ref: { file: rs[0].ref.file } }));
  },
};
