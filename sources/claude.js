// Claude.ai conversations (Settings → Privacy → Export data), unzipped into _raw/llm-chats/Claude/extracted/
// (conversations.json). The timeline gets one line per conversation, on the day it began, with its summary's first
// sentence or its opening message; conversations before config.claude.skipBefore get none (months ingested by
// hand). The citation carries the conversation's uuid, which is how a line is known to be there already.
// Every message is a record too, so source-dump.js prints the conversations whole and the search index has them:
// what was typed and what Claude answered, without its thinking and tool calls (but with the artifacts it made and
// the text of files attached). Projects (projects/*.json) get a line on the day made and are printed whole, with
// their instructions and documents; memories.json is printed on the day it was exported.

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

const cap = (s, n) => (s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, '')}…`);
// What a message says: its text parts and the artifacts it made (their text, capped), leaving out thinking, other
// tool calls and their results, and the export's stand-in for an artifact it can't show; for the owner's messages,
// the text the export kept of attached files (capped)
function said(m) {
  const parts = [];
  for (const p of m.content || []) {
    if (p.type === 'text' && p.text) parts.push(p.text);
    else if (p.type === 'tool_use' && p.name === 'artifacts' && p.input) {
      const { title, content, command } = p.input;
      if (content && command !== 'update') parts.push(`[artifact: ${title || 'untitled'}]\n${cap(content, 4000)}`);
      else if (command === 'update' || command === 'rewrite') parts.push(`[artifact updated: ${title || p.input.id || 'untitled'}]`);
    }
  }
  for (const a of m.attachments || []) if (a.extracted_content) parts.push(`[file ${a.file_name || 'attachment'}:]\n${cap(a.extracted_content, 2000)}`);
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
  dump: { message: 'thread', project: 'posts', memory: 'posts' },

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
          id: c.uuid, kind: 'conversation', time: Date.parse(c.created_at), text: name,   // on the owner's clock, not UTC's
          data: { snippet: c.summary ? firstSentence(c.summary) : first && first.text ? firstSentence(first.text) : '' }, ref,
        };
      }
      // the day it began is in the heading, since a month's dump may hold only the end of a long conversation
      let thread = `Claude: "${name}" (began ${c.created_at.slice(0, 10)})`;
      for (let n = 2; titles.has(thread); n++) thread = `Claude: "${name}" (began ${c.created_at.slice(0, 10)}, #${n})`;
      titles.add(thread);
      for (const m of c.chat_messages || []) {
        const text = said(m), attachments = [...(m.attachments || []).filter((a) => !a.extracted_content), ...(m.files || [])].map((a) => ({ type: 'file', label: `[file: ${a.file_name || 'attachment'}]` }));
        if (!text && !attachments.length) continue;
        yield {
          id: `${c.uuid}:${m.uuid}`, kind: 'message', time: Date.parse(m.created_at || c.created_at), thread,
          author: m.sender === 'human' ? ctx.config.owner.name : 'Claude', text, attachments, ref,
        };
      }
    }

    // projects (projects/*.json): their description, instructions and documents, on the day each was made
    const pdir = path.join(path.dirname(file(ctx)), 'projects');
    if (fs.existsSync(pdir)) for (const f of fs.readdirSync(pdir).filter((f) => f.endsWith('.json'))) {
      let p; try { p = JSON.parse(fs.readFileSync(path.join(pdir, f), 'utf8')); } catch { continue; }
      if (!p.created_at || p.is_starter_project) continue;
      const body = [p.description && `Description: ${p.description}`, p.prompt_template && `Instructions:\n${p.prompt_template}`,
        ...(p.docs || []).map((d) => `[document ${(d.filename || 'untitled').split('\n')[0]}:]\n${cap(d.content || '', 6000)}`)].filter(Boolean).join('\n\n');
      yield { id: `project:${p.uuid}`, kind: 'project', time: Date.parse(p.created_at), author: ctx.config.owner.name, text: `Claude project "${p.name}"\n\n${body}`,
        data: { name: p.name, description: p.description || '' }, ref: { file: ctx.rel(path.join(pdir, f)) } };
    }
    // what Claude remembered of the owner (memories.json), on the day it was exported
    const mem = path.join(path.dirname(file(ctx)), 'memories.json');
    if (fs.existsSync(mem)) {
      let j = []; try { j = JSON.parse(fs.readFileSync(mem, 'utf8')); } catch { /* unreadable */ }
      const text = (Array.isArray(j) ? j : [j]).flatMap((x) => Object.values(x || {}).filter((v) => typeof v === 'string')).join('\n\n').trim();
      if (text) yield { id: 'memories', kind: 'memory', time: fs.statSync(mem).mtimeMs, author: 'Claude', text: `What Claude's memory held about ${ctx.config.owner.name}, as exported:\n\n${text}`, ref: { file: ctx.rel(mem) } };
    }
  },

  // one line per conversation and project; messages and the memory are for readers
  lines: (records) => [
    ...records.filter((r) => r.kind === 'conversation').map((r) => ({ label: 'Claude', text: r.data.snippet ? `"${r.text}" — ${r.data.snippet}` : `"${r.text}"`, ref: r.ref, seenAs: [r.id] })),
    ...records.filter((r) => r.kind === 'project').map((r) => ({ label: 'Claude project created', text: `"${r.data.name}"${r.data.description ? ` — ${cap(r.data.description, 200)}` : ''}`, ref: r.ref })),
  ],
};
