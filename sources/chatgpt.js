// ChatGPT, from OpenAI's data export (Settings → Data controls → Export), unzipped into
// _raw/llm-chats/OpenAI/extracted/ (conversations-*.json). One record per conversation, on the day it began, with
// its model and the prompts of any images it made. The line's citation carries the conversation's id, which is how
// a line is known to be there already. Rollups read the conversations themselves (see /ingest).

const fs = require('fs');
const path = require('path');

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

module.exports = {
  id: 'chatgpt',
  name: 'ChatGPT',
  describe: 'ChatGPT → Settings → Data controls → Export data; unzip into _raw/llm-chats/OpenAI/extracted/',
  folder: 'llm-chats/OpenAI/extracted',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.startsWith('conversations-')).sort()) {
      for (const c of JSON.parse(fs.readFileSync(path.join(dir(ctx), f), 'utf8'))) {
        if (!c.create_time) continue;
        yield {
          id: c.id || `${f}:${c.create_time}`, kind: 'conversation', time: c.create_time * 1000,
          text: (c.title || 'Untitled').replace(/\n/g, ' ').trim(),
          data: { model: c.default_model_slug || '', images: imagePrompts(c.mapping), convo: c.id || null },
          ref: { file: `${ctx.rel(path.join(dir(ctx), f))}${c.id ? ` \`${c.id}\`` : ''}` },
        };
      }
    }
  },

  lines(records) {
    return records.map((r) => {
      const imgs = r.data.images;
      return {
        label: 'ChatGPT', after: r.data.model ? ` [${r.data.model}]` : '',
        text: `"${r.text}"${imgs.length ? ` — generated ${imgs.length} image(s): "${imgs.slice(0, 2).map((p) => truncate(p)).join('", "')}"` : ''}`,
        ref: r.ref, seenAs: r.data.convo ? [r.data.convo] : [],
      };
    });
  },
};
