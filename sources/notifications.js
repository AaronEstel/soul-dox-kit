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
  detect: (ctx) => fs.existsSync(dir(ctx)) && fs.readdirSync(dir(ctx)).some((f) => /^(pc|phone)-.*\.jsonl$/.test(f)),
  dedupe: 'label',
  dump: 'thread',
  maskDump: true,

  *read(ctx) {
    // The phone's own notifications, as Phone Link held them (scripts/snapshot-phone-link.js): Android's record of
    // each, with the app's name, the chat or sender as its title, and the messages it showed. Android reissues a
    // chat's notification as messages arrive, each time listing the unread ones again, so a message is taken once:
    // the first time it shows for that chat, until the chat's notification is cleared.
    const showing = new Map();   // app and chat -> the messages its last notification listed
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => /^phone-.*\.jsonl$/.test(f)).sort()) {
      const file = path.join(dir(ctx), f);
      const rows = fs.readFileSync(file, 'utf8').split('\n').map((line, i) => ({ line, i })).filter((x) => x.line).map((x) => ({ ...JSON.parse(x.line), i: x.i }));
      rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      for (const n of rows) {
        let j; try { j = JSON.parse(n.json); } catch { continue; }
        if (j.isOngoing) continue;   // a call in progress, a download: not a message
        const app = `${j.appName || n.package} (phone)`;
        const title = String(j.title || (j.senderNames || [])[0] || '').trim() || 'someone';
        const who = ctx.aliases.name(j.appName || n.package, title) || title;
        const msgs = (Array.isArray(j.messages) && j.messages.length ? j.messages : [j.text]).map((m) => String(m || '').trim()).filter(Boolean);
        const before = showing.get(`${n.package}|${title}`) || [];
        // what this notification lists beyond what the last one did (the same messages, with new ones at the end)
        let fresh = msgs;
        for (let k = Math.min(before.length, msgs.length); k > 0; k--) if (before.slice(-k).join('\n') === msgs.slice(0, k).join('\n')) { fresh = msgs.slice(k); break; }
        showing.set(`${n.package}|${title}`, msgs);
        for (const [k, text] of fresh.entries()) {
          yield { id: `${n.key}|${k}`, kind: 'notification', time: Date.parse(n.at) + k, thread: `Notifications: ${app}: ${who}`, author: who, text,
            data: { app, who }, ref: { file: ctx.rel(file), locator: `line ${n.i + 1}` } };
        }
      }
    }
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => /^pc-.*\.jsonl$/.test(f)).sort()) {
      const file = path.join(dir(ctx), f);
      for (const [i, line] of fs.readFileSync(file, 'utf8').split('\n').entries()) {
        if (!line) continue;
        const n = JSON.parse(line);
        if (n.phone && !n.from) continue;   // Phone Link's own tips; the phone's notifications come from its database, above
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
