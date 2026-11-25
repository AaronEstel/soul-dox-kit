// Google Tasks and the Google account's change history, from Google Takeout (_raw/google/extracted/Takeout/):
//   Tasks/Tasks.json: the one-off tasks, on the day made and the day done. Repeating tasks (task_recurrence_id;
//     a monthly "timesheet" and its like) are left out: they're reminders, not things decided.
//   Google Account/*.ChangeHistory.html: services added to or removed from the account, and the primary email
//     changing (the addresses themselves aren't written).

const fs = require('fs');
const path = require('path');

const root = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout');
const SERVICE = { SERVICE_ADDED: 'added', SERVICE_REMOVED: 'removed' };

module.exports = {
  id: 'google-tasks',
  name: 'Google Tasks and account changes',
  describe: 'Google Takeout → Tasks and Google Account; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Tasks',
  family: 'google',
  detect: (ctx) => fs.existsSync(path.join(root(ctx), 'Tasks', 'Tasks.json')) || fs.existsSync(path.join(root(ctx), 'Google Account')),
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    const tf = path.join(root(ctx), 'Tasks', 'Tasks.json');
    if (fs.existsSync(tf)) {
      const ref = { file: ctx.rel(tf) };
      const lists = JSON.parse(fs.readFileSync(tf, 'utf8')).items || [];
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
      // a title that repeats anywhere is a reminder, its first copy (the template) included
      const repeating = new Set(lists.flatMap((l) => (l.items || []).filter((t) => t.task_recurrence_id).map((t) => clean(t.title).toLowerCase())));
      for (const list of lists) {
        for (const t of list.items || []) {
          const title = clean(t.title);
          if (!title || t.task_recurrence_id || repeating.has(title.toLowerCase())) continue;
          const where = list.title && !/'s list$/.test(list.title) ? list.title : '';
          const made = Date.parse(t.created || ''), done = Date.parse(t.completed || '');
          if (Number.isFinite(made)) yield { id: `made:${t.id}`, kind: 'task', time: made, text: title, data: { how: 'added', list: where }, ref };
          if (t.status === 'completed' && Number.isFinite(done)) yield { id: `done:${t.id}`, kind: 'task', time: done, text: title, data: { how: 'done', list: where }, ref };
        }
      }
    }
    const adir = path.join(root(ctx), 'Google Account');
    for (const f of fs.existsSync(adir) ? fs.readdirSync(adir).filter((f) => /ChangeHistory\.html$/.test(f)) : []) {
      const rows = fs.readFileSync(path.join(adir, f), 'utf8').split(/<\/tr>/i).map((r) => [...r.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim()));
      for (const [i, c] of rows.entries()) {
        const time = Date.parse((c[0] || '').replace(' Z', 'Z').replace(' ', 'T'));
        if (!Number.isFinite(time)) continue;
        const type = c[2], value = c[4] || c[3] || '';
        const text = SERVICE[type] ? (/^\[Unknown/.test(value) ? null : `${value} ${SERVICE[type]}`) : type === 'PRIMARY_EMAIL_CHANGED' ? 'primary email changed' : null;
        if (text) yield { id: `account:${i}:${time}`, kind: 'account', time, text, ref: { file: ctx.rel(path.join(adir, f)) } };
      }
    }
  },

  lines(records) {
    const out = [];
    for (const how of ['added', 'done']) {
      const ts = records.filter((r) => r.kind === 'task' && r.data.how === how);
      if (ts.length) out.push({ label: `Google Tasks (${how})`, text: ts.map((r) => `"${r.text}"${r.data.list ? ` [${r.data.list}]` : ''}`).join('; '), ref: ts[0].ref });
    }
    const acct = records.filter((r) => r.kind === 'account');
    if (acct.length) out.push({ label: 'Google account', text: acct.map((r) => r.text).join('; '), ref: acct[0].ref });
    return out;
  },
};
