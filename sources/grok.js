// Grok chats from the Twitter/X archive (_raw/twitter/<archive>/data/grok-chat-item.js). One record per message;
// the timeline gets one line per chat, on the day it began, with its opening question and any images it made.
// The citation carries the chat's id, which is how a line is known to be there already.

const fs = require('fs');
const path = require('path');

const loadJS = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^window\.[^\s]+ = /, ''));
const truncate = (t, max = 200) => (!t || t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')}…`);

module.exports = {
  id: 'grok',
  name: 'Grok (in the X archive)',
  describe: 'part of the Twitter/X archive: _raw/twitter/<archive>/data/grok-chat-item.js',
  folder: 'twitter',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'twitter')),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: 'thread',

  *read(ctx) {
    const dir = path.join(ctx.RAW, 'twitter');
    // archives oldest first; a later archive adds only the messages the earlier ones didn't have
    const had = new Set(), started = new Set();
    for (const d of fs.readdirSync(dir).sort()) {
      const f = path.join(dir, d, 'data', 'grok-chat-item.js');
      if (!fs.existsSync(f)) continue;
      const src = ctx.rel(f);
      const items = loadJS(f).map((x) => x.grokChatItem).filter((g) => g.chatId && g.createdAt);
      // each chat as a whole: its opening question and the images it made (items are in order)
      const chats = new Map();
      for (const g of items) {
        const c = chats.get(g.chatId) || chats.set(g.chatId, { ask: null, mode: g.grokMode?.name || '', images: [] }).get(g.chatId);
        if (!c.ask && g.sender?.name === 'User') c.ask = g.message;
        if (g.sender?.name === 'Agent' && g.attachments?.length && g.message?.includes('generated an image')) { const m = g.message.match(/prompt:\s*'([^']+)'/); if (m) c.images.push(m[1]); }
      }
      for (const [i, g] of items.entries()) {
        const key = `${g.chatId}|${g.createdAt}|${g.sender?.name}|${(g.message || '').slice(0, 80)}`;
        if (had.has(key)) continue;
        had.add(key);
        const first = !started.has(g.chatId);
        started.add(g.chatId);
        yield {
          id: `${d}:${i}`, kind: 'message', time: Date.parse(g.createdAt),
          thread: `Grok chat ${g.chatId}`, author: g.sender?.name === 'User' ? ctx.config.owner.name : 'Grok', text: g.message || '',
          data: { chat: g.chatId, first, ...(first ? chats.get(g.chatId) : {}) },
          ref: { file: `${src} \`${g.chatId}\`` },
        };
      }
    }
  },

  // one line per chat, on the day of its first message
  lines(records) {
    return records.filter((r) => r.data.first).map(({ data: c, ref }) => ({
      label: 'Grok', after: c.mode && c.mode !== 'Regular' ? ` [${c.mode} mode]` : '',
      text: `"${truncate(c.ask || 'Untitled')}"${c.images.length ? ` — generated ${c.images.length} image(s): "${c.images.slice(0, 2).map((p) => truncate(p, 60)).join('", "')}${c.images.length > 2 ? '…' : '"'}` : ''}`,
      ref, seenAs: [c.chat],
    }));
  },
};
