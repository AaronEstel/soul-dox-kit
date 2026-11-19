// Claude.ai conversations (Settings → Privacy → Export data), unzipped into _raw/llm-chats/Claude/extracted/
// (conversations.json). The timeline gets one line per conversation, on the day it began, with its summary's first
// sentence or its opening message; conversations before config.claude.skipBefore get none (months ingested by
// hand). The citation carries the conversation's uuid, which is how a line is known to be there already.
// Every message is a record too, so source-dump.js prints the conversations whole and the search index has them:
// what was typed and what Claude answered, without its thinking and tool calls.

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

// What a message says: its text parts, leaving out thinking, tool calls and their results, and the export's
// stand-in for an artifact it can't show
function said(m) {
  const parts = (m.content || []).filter((p) => p.type === 'text' && p.text).map((p) => p.text);
  return (parts.length ? parts.join('\n') : m.text || '')
    .replace(/```\s*Viewing artifacts created via the Analysis Tool web feature preview isn['’]t yet supported on mobile\.\s*```/g, '[artifact]')
    .replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = {
  id: 'claude',
  name: 'Claude.ai',
  describe: 'claude.ai → Settings → Privacy → Export data; unzip into _raw/llm-chats/Claude/extracted/',
  folder: 'llm-chats/Claude/extracted',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'line',
  dump: { message: 'thread' },

  *read(ctx) {
    const cutoff = new Date((ctx.config.claude || {}).skipBefore || 0);
    const titles = new Set();
    for (const c of JSON.parse(fs.readFileSync(file(ctx), 'utf8'))) {
      if (!c.created_at) continue;
      const name = (c.name || 'Untitled').replace(/\n/g, ' ').trim();
      const ref = { file: `Claude/conversations.json \`${c.uuid}\`` };   // as the timeline has always cited it
      if (new Date(c.created_at) >= cutoff) {
        const first = (c.chat_messages || []).find((m) => m.sender === 'human');
        yield {
          id: c.uuid, kind: 'conversation', day: c.created_at.slice(0, 10), text: name,
          data: { snippet: c.summary ? firstSentence(c.summary) : first && first.text ? firstSentence(first.text) : '' }, ref,
        };
      }
      // the day it began is in the heading, since a month's dump may hold only the end of a long conversation
      let thread = `Claude: "${name}" (began ${c.created_at.slice(0, 10)})`;
      for (let n = 2; titles.has(thread); n++) thread = `Claude: "${name}" (began ${c.created_at.slice(0, 10)}, #${n})`;
      titles.add(thread);
      for (const m of c.chat_messages || []) {
        const text = said(m), attachments = [...(m.attachments || []), ...(m.files || [])].map((a) => ({ type: 'file', label: `[file: ${a.file_name || 'attachment'}]` }));
        if (!text && !attachments.length) continue;
        yield {
          id: `${c.uuid}:${m.uuid}`, kind: 'message', time: Date.parse(m.created_at || c.created_at), thread,
          author: m.sender === 'human' ? ctx.config.owner.name : 'Claude', text, attachments, ref,
        };
      }
    }
  },

  // one line per conversation; its messages are for readers
  lines: (records) => records.filter((r) => r.kind === 'conversation').map((r) => ({ label: 'Claude', text: r.data.snippet ? `"${r.text}" — ${r.data.snippet}` : `"${r.text}"`, ref: r.ref, seenAs: [r.id] })),
};
