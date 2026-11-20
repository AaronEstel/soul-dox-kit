// Messenger, from the Facebook download (Settings → Your Facebook information → Download your information, JSON):
// _raw/facebook/extracted/your_facebook_activity/messages/<folder>/<thread>/message_N.json, media beside them.
// One record per message. The timeline gets one "**Messenger: Name**" line per thread per day for the inbox and
// the threads that later moved to end-to-end encryption (e2ee_cutover; their later messages are messenger-e2ee);
// archived, filtered and request threads are in source-dump.js and search but get no timeline lines.

const fs = require('fs');
const path = require('path');

const FOLDERS = ['inbox', 'archived_threads', 'filtered_threads', 'message_requests', 'e2ee_cutover'];
const ON_TIMELINE = new Set(['inbox', 'e2ee_cutover']);
const root = (ctx) => path.join(ctx.RAW, 'facebook', 'extracted');
const msgDir = (ctx) => path.join(root(ctx), 'your_facebook_activity', 'messages');

// Facebook writes UTF-8 bytes as latin1 code points
const fixFb = (s) => (s && /[\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s || '');

module.exports = {
  id: 'messenger',
  name: 'Messenger',
  describe: 'Facebook → Settings → Download your information (JSON, all time); unzip into _raw/facebook/extracted/',
  folder: 'facebook/extracted/your_facebook_activity/messages',
  detect: (ctx) => fs.existsSync(msgDir(ctx)),
  dedupe: 'label',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: 'thread',

  *read(ctx) {
    const self = ctx.config.owner.displayNames || [];
    const who = (n) => (self.includes(n) ? ctx.config.owner.name : n.split(' ')[0]);
    const media = (x, type) => ({ type, ...(x.uri ? { path: path.join(root(ctx), x.uri) } : {}) });
    for (const folder of FOLDERS) {
      const dir = path.join(msgDir(ctx), folder);
      if (!fs.existsSync(dir)) continue;
      const taken = new Map();   // several threads can share a title ("Facebook user": deleted accounts)
      for (const t of fs.readdirSync(dir)) {
        const tdir = path.join(dir, t);
        if (!fs.statSync(tdir).isDirectory()) continue;
        const files = fs.readdirSync(tdir).filter((f) => /^message_\d+\.json$/.test(f));
        if (!files.length) continue;
        const parsed = files.map((f) => ({ f, j: JSON.parse(fs.readFileSync(path.join(tdir, f), 'utf8')) }));
        // the dump names a thread by its last file's title, the timeline by its first's (they agree in practice)
        let name = fixFb(parsed.at(-1).j.title) || t;
        const n = (taken.get(name) || 0) + 1;
        taken.set(name, n);
        if (n > 1) name = `${name} #${n}`;
        const label = `Messenger: ${fixFb(parsed[0].j.title) || t}`;
        for (const { f, j } of parsed) {
          for (const [i, m] of (j.messages || []).entries()) {
            if (!m.timestamp_ms) continue;
            const reacts = (m.reactions || []).map((r) => `${fixFb(r.reaction)} ${who(fixFb(r.actor))}`);
            const attachments = [
              ...(m.photos || []).map((x) => media(x, 'photo')),
              ...(m.videos || []).map((x) => media(x, 'video')),
              ...(m.audio_files || []).map((x) => media(x, 'voice')),
              ...(m.gifs || []).map((x) => media(x, 'gif')),
              ...(m.sticker ? [media(m.sticker, 'sticker')] : []),
              ...(m.files || []).map((x) => ({ ...media(x, 'file'), label: `[file: ${path.basename(x.uri || '')}]` })),
            ];
            yield {
              id: `${folder}/${t}/${f}:${i}`,
              kind: m.call_duration != null ? 'call' : 'message',
              time: m.timestamp_ms,
              thread: `Messenger: ${name} (${folder})`,
              author: fixFb(m.sender_name),
              text: [m.is_unsent ? '[unsent]' : fixFb(m.content), reacts.length ? `(${reacts.join(', ')})` : ''].filter(Boolean).join(' '),
              attachments,
              links: m.share?.link ? [m.share.link] : [],
              data: { label, folder },
              ref: { file: ctx.rel(path.join(tdir, f)), locator: `message ${i + 1}` },
            };
          }
        }
      }
    }
  },

  lines(records) {
    const byLabel = new Map();
    for (const r of records) if (ON_TIMELINE.has(r.data.folder) && !byLabel.has(r.data.label)) byLabel.set(r.data.label, r.ref.file);
    return [...byLabel].map(([label, file]) => ({ label, ref: { file } }));
  },
};
