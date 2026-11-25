// ChatGPT, from OpenAI's data export (Settings → Data controls → Export), unzipped into
// _raw/llm-chats/OpenAI/extracted/ (conversations-*.json). The timeline gets one line per conversation, on the day
// it began, with its model and the prompts of any images it made. The line's citation carries the conversation's
// id, which is how a line is known to be there already.
// Every message is a record too, so source-dump.js prints the conversations whole and the search index has them:
// what was typed and what ChatGPT answered (the branch the conversation ended on), without system messages, custom
// instructions, reasoning, code it ran and tool output. Each version of the custom instructions is a record of its
// own, on the day it was first in use (the export keeps them only in the conversations that ran under them), with
// a line saying which half changed.

const fs = require('fs');
const path = require('path');
const { localStamp } = require('../scripts/lib/local-time');

const dir = (ctx) => path.join(ctx.RAW, 'llm-chats', 'OpenAI', 'extracted');
const truncate = (t, max = 80) => (!t || t.length <= max ? t : `${t.slice(0, max).replace(/\s+\S*$/, '')}…`);
// image prompts: the old format's dalle metadata, or the newer tool calls' JSON { prompt }
function imagePrompts(mapping) {
  const out = [];
  for (const m of Object.values(mapping || {})) {
    for (const p of m.message?.content?.parts || []) {
      if (typeof p === 'object' && p?.metadata?.dalle?.prompt) out.push(p.metadata.dalle.prompt);
      if (typeof p === 'string' && p.trim().startsWith('{')) { try { const j = JSON.parse(p); if (j.prompt) out.push(j.prompt); } catch { /* not JSON */ } }
    }
  }
  return out;
}

// An answer that is only a call to the image tool ({ "prompt": …, "size": … }) reads as what it asked for
function imageCall(text) {
  if (!text.startsWith('{')) return text;
  try { const j = JSON.parse(text); return typeof j.prompt === 'string' ? `[made an image: "${j.prompt.replace(/\s+/g, ' ').trim()}"]` : text; } catch { return text; }
}

// The messages on the branch a conversation ended on, oldest first (edits and regenerations leave other branches)
function branch(c) {
  const out = [];
  for (let id = c.current_node, n = 0; id && c.mapping?.[id] && n < 100000; id = c.mapping[id].parent, n++) if (c.mapping[id].message) out.push(c.mapping[id].message);
  return out.reverse();
}

module.exports = {
  id: 'chatgpt',
  name: 'ChatGPT',
  describe: 'ChatGPT → Settings → Data controls → Export data; unzip into _raw/llm-chats/OpenAI/extracted/',
  folder: 'llm-chats/OpenAI/extracted',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  dump: { message: 'thread', instructions: 'posts' },

  *read(ctx) {
    const titles = new Set(), versions = new Map();   // custom instructions: each version, when first seen
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.startsWith('conversations-')).sort()) {
      for (const c of JSON.parse(fs.readFileSync(path.join(dir(ctx), f), 'utf8'))) {
        if (!c.create_time) continue;
        for (const n of Object.values(c.mapping || {})) {
          const u = n.message?.metadata?.user_context_message_data;
          if (!u || !(u.about_user_message || u.about_model_message)) continue;
          const k = `${u.about_user_message || ''}\u0000${u.about_model_message || ''}`, t = (n.message.create_time || c.create_time) * 1000;
          if (!versions.has(k) || versions.get(k).t > t) versions.set(k, { t, u, file: f });
        }
        const id = c.id || `${f}:${c.create_time}`, title = (c.title || 'Untitled').replace(/\n/g, ' ').trim();
        const ref = { file: `${ctx.rel(path.join(dir(ctx), f))}${c.id ? ` \`${c.id}\`` : ''}` };
        yield {
          id, kind: 'conversation', time: c.create_time * 1000, text: title,
          data: { model: c.default_model_slug || '', images: imagePrompts(c.mapping), convo: c.id || null }, ref,
        };
        // the day it began is in the heading, since a month's dump may hold only the end of a long conversation
        const began = localStamp(c.create_time * 1000).day;
        let thread = `ChatGPT: "${title}" (began ${began})`;
        for (let n = 2; titles.has(thread); n++) thread = `ChatGPT: "${title}" (began ${began}, #${n})`;
        titles.add(thread);
        let at = c.create_time * 1000;   // a message with no time of its own keeps the one before it
        for (const m of branch(c)) {
          const role = m.author?.role, type = m.content?.content_type;
          if (m.create_time) at = m.create_time * 1000;
          if (!(role === 'user' || role === 'assistant') || !/^(text|multimodal_text)$/.test(type) || m.metadata?.is_visually_hidden_from_conversation) continue;
          const parts = m.content.parts || [];
          const text = parts.filter((p) => typeof p === 'string').join('\n').replace(/\ue200[^\ue201]*\ue201/g, '').replace(/\n{3,}/g, '\n\n').trim();
          const attachments = parts.filter((p) => p && typeof p === 'object').map(() => ({ type: 'photo' }));
          if (!text && !attachments.length) continue;
          yield { id: `${id}:${m.id}`, kind: 'message', time: at, thread, author: role === 'user' ? ctx.config.owner.name : 'ChatGPT', text: role === 'assistant' ? imageCall(text) : text, attachments, ref };
        }
      }
    }
    let prev = { about_user_message: '', about_model_message: '' };
    for (const { t, u, file } of [...versions.values()].sort((a, b) => a.t - b.t)) {
      const changed = [u.about_user_message !== prev.about_user_message && 'about him', u.about_model_message !== prev.about_model_message && 'how to respond'].filter(Boolean);
      yield {
        id: `instructions:${t}`, kind: 'instructions', time: t, author: ctx.config.owner.name,
        text: `ChatGPT custom instructions (in use from here; changed: ${changed.join(' and ')})\n\nWhat ChatGPT should know about me:\n${u.about_user_message || '(empty)'}\n\nHow ChatGPT should respond:\n${u.about_model_message || '(empty)'}`,
        data: { changed }, ref: { file: ctx.rel(path.join(dir(ctx), file)) },
      };
      prev = u;
    }
  },

  // one line per conversation; its messages are for readers
  lines(records) {
    const set = records.filter((r) => r.kind === 'instructions').map((r) => ({ label: 'ChatGPT custom instructions', text: `changed ${r.data.changed.join(' and ')} (first seen in use; the dump has the text)`, ref: r.ref }));
    return set.concat(records.filter((r) => r.kind === 'conversation').map((r) => {
      const imgs = r.data.images;
      return {
        label: 'ChatGPT', after: r.data.model ? ` [${r.data.model}]` : '',
        text: `"${r.text}"${imgs.length ? ` — generated ${imgs.length} image(s): "${imgs.slice(0, 2).map((p) => truncate(p)).join('", "')}"` : ''}`,
        ref: r.ref, seenAs: r.data.convo ? [r.data.convo] : [],
      };
    }));
  },
};
