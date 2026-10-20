// Claude.ai conversations (Settings → Privacy → Export data), unzipped into _raw/llm-chats/Claude/extracted/
// (conversations.json). One record per conversation, on the day it began, with its summary's first sentence or its
// opening message. Conversations before config.claude.skipBefore are left out (months ingested by hand). The
// citation carries the conversation's uuid, which is how a line is known to be there already.

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'llm-chats', 'Claude', 'extracted', 'conversations.json');
function firstSentence(text, max = 280) {
  if (!text) return '';
  text = text.replace(/^\*\*[^*]+\*\*\s*\n+/, '').trim();   // "**Conversation Overview**"
  const chunk = text.slice(0, max), end = chunk.search(/[.!?]\s/);
  if (end > 40) return chunk.slice(0, end + 1).trim();
  return chunk.replace(/\s+\S*$/, '').trim() + (text.length > max ? '…' : '');
}

module.exports = {
  id: 'claude',
  name: 'Claude.ai',
  describe: 'claude.ai → Settings → Privacy → Export data; unzip into _raw/llm-chats/Claude/extracted/',
  folder: 'llm-chats/Claude/extracted',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    const cutoff = new Date((ctx.config.claude || {}).skipBefore || 0);
    for (const c of JSON.parse(fs.readFileSync(file(ctx), 'utf8'))) {
      if (!c.created_at || new Date(c.created_at) < cutoff) continue;
      const first = (c.chat_messages || []).find((m) => m.sender === 'human');
      yield {
        id: c.uuid, kind: 'conversation', day: c.created_at.slice(0, 10),
        text: (c.name || 'Untitled').replace(/\n/g, ' ').trim(),
        data: { snippet: c.summary ? firstSentence(c.summary) : first && first.text ? firstSentence(first.text) : '' },
        ref: { file: `Claude/conversations.json \`${c.uuid}\`` },   // as the timeline has always cited it
      };
    }
  },

  lines: (records) => records.map((r) => ({ label: 'Claude', text: r.data.snippet ? `"${r.text}" — ${r.data.snippet}` : `"${r.text}"`, ref: r.ref, seenAs: [r.id] })),
};
