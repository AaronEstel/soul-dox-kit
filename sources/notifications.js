// Notifications Windows held from the apps named in config.notifications.apps, as scripts/snapshot-notifications.js
// saves them to _raw/notifications/pc-YYYY-MM.jsonl: for a messaging app, each is a message someone sent (its title
// is who, or the chat; its text the message, sometimes cut short), so they are the other side of conversations whose
// exports hold only the owner's own. Phone Link's are the phone's notifications, named by the phone app that sent
// them. Incoming only, and nothing arrives for a chat that was open. Timeline: a line per app per day, with who
// from; source-dump.js and search read them as conversations, a thread per app and sender, identifiers masked.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'notifications');
const list = (pairs, max = 5) => { const shown = pairs.slice(0, max).map(([k, n]) => (n > 1 ? `${k} (${n})` : k)); return `${shown.join(', ')}${pairs.length > max ? ` and ${pairs.length - max} more` : ''}`; };

module.exports = {
  id: 'notifications',
  name: 'Notifications',
  describe: 'saved from Windows\' notification centre by scripts/snapshot-notifications.js for the apps in config.notifications.apps',
  folder: 'notifications',
  detect: (ctx) => fs.existsSync(dir(ctx)) && fs.readdirSync(dir(ctx)).some((f) => /^pc-.*\.jsonl$/.test(f)),
  dedupe: 'label',
  dump: 'thread',
  maskDump: true,

  *read(ctx) {
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => /^pc-.*\.jsonl$/.test(f)).sort()) {
      const file = path.join(dir(ctx), f);
      for (const [i, line] of fs.readFileSync(file, 'utf8').split('\n').entries()) {
        if (!line) continue;
        const n = JSON.parse(line);
        // Phone Link names the phone app in the notification itself
        const app = n.phone ? `${n.from || 'phone'} (phone)` : n.app;
        const who = ctx.aliases.name(n.app, n.title) || n.title;
        yield { id: n.key, kind: 'notification', time: Date.parse(n.at), thread: `Notifications: ${app}: ${who}`, author: who, text: n.text || '[no text]',
          data: { app, who }, ref: { file: ctx.rel(file), locator: `line ${i + 1}` } };
      }
    }
  },

  lines(records) {
    const byApp = new Map();
    for (const r of records) (byApp.get(r.data.app) || byApp.set(r.data.app, []).get(r.data.app)).push(r);
    return [...byApp].map(([app, rs]) => {
      const from = new Map();
      for (const r of rs) from.set(r.data.who, (from.get(r.data.who) || 0) + 1);
      return { label: `Notifications: ${app}`, text: `${rs.length} — ${list([...from].sort((a, b) => b[1] - a[1]))}`, ref: { file: rs[0].ref.file } };
    });
  },
};
