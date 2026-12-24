// Messenger's end-to-end encrypted chats, downloaded from secure storage (messenger.com → Privacy & safety →
// End-to-end encrypted chats → Message storage → Download secure storage data), unzipped into
// _raw/facebook-e2ee/extracted/: one "<Name>_<n>.json" per thread plus media/. The regular Facebook download stops
// each of these threads when it switched to encryption (see messenger.js). Same "**Messenger: Name**" label.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'facebook-e2ee', 'extracted');
const TYPE = (uri) => {
  const ext = (uri || '').split('.').pop().toLowerCase();
  return ext === 'gif' ? 'gif' : /^(mp4|mov|webm)$/.test(ext) ? 'video' : /^(m4a|mp3|aac|ogg|wav)$/.test(ext) ? 'voice' : 'photo';
};

module.exports = {
  id: 'messenger-e2ee',
  name: 'Messenger (encrypted)',
  describe: 'messenger.com → Privacy & safety → End-to-end encrypted chats → Message storage → Download secure storage data; unzip into _raw/facebook-e2ee/extracted/',
  folder: 'facebook-e2ee/extracted',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'label',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: 'thread',
  family: 'messenger',   // source-dump.js --only=messenger includes it

  *read(ctx) {
    const self = (ctx.config.owner.displayNames || [])[0];
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.endsWith('.json')).sort()) {
      const j = JSON.parse(fs.readFileSync(path.join(dir(ctx), f), 'utf8'));
      const others = (j.participants || []).filter((p) => p !== self);
      const title = others.join(', ') || (j.threadName || f).replace(/_\d+(\.json)?$/, '');
      if (!Array.isArray(j.messages)) continue;   // export_report.json and the like: not a thread
      for (const [i, m] of j.messages.entries()) {
        const reacts = (m.reactions || []).map((r) => `${r.reaction} ${r.actor === self ? ctx.config.owner.name : r.actor.split(' ')[0]}`);
        yield {
          id: `${f}:${i}`,
          kind: 'message',
          time: m.timestamp,
          thread: `Messenger: ${title} (encrypted)`,
          author: m.senderName,
          people: others,
          text: m.isUnsent ? '[unsent]' : [m.text || '', reacts.length ? `(${reacts.join(', ')})` : ''].filter(Boolean).join(' '),
          attachments: m.isUnsent ? [] : (m.media || []).map((x) => ({ type: TYPE(x.uri), ...(x.uri ? { path: path.join(dir(ctx), x.uri) } : {}) })),
          data: { label: `Messenger: ${title}` },
          ref: { file: ctx.rel(path.join(dir(ctx), f)), locator: `message ${i + 1}` },
        };
      }
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) (by.get(r.data.label) || by.set(r.data.label, []).get(r.data.label)).push(r);
    return [...by].map(([label, rs]) => ({ label, text: `${rs.length} ${rs.length === 1 ? 'message' : 'messages'}`, ref: { file: rs[0].ref.file } }));
  },
};
