// Google Chat and Hangouts, from Google Takeout (_raw/google/extracted/Takeout/Google Chat/Groups/<group>/:
// messages.json and group_info.json). One record per message; the timeline gets one line per group per day.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Google Chat', 'Groups');
// "Wednesday, November 27, 2013 at 12:19:03 AM UTC" -> ms
const when = (s) => Date.parse((s || '').replace(/^\w+, /, '').replace(' at ', ' '));
const MONTHS = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12 };
// the date as written, which is what the timeline files by
function dayOfText(s) {
  const m = (s || '').match(/(\w+)\s+(\d+),\s+(\d{4})/);
  return m && MONTHS[m[1]] ? `${m[3]}-${String(MONTHS[m[1]]).padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
}

module.exports = {
  id: 'google-chat',
  name: 'Google Chat',
  describe: 'Google Takeout → Google Chat; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Google Chat',
  family: 'gchat',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: 'thread',

  *read(ctx) {
    const self = ctx.config.owner.displayNames || [];
    const mine = (ctx.config.owner.emails || []).map((e) => e.toLowerCase());
    for (const g of fs.readdirSync(dir(ctx))) {
      const gp = path.join(dir(ctx), g);
      const mf = path.join(gp, 'messages.json');
      if (!fs.existsSync(mf)) continue;
      const info = fs.existsSync(path.join(gp, 'group_info.json')) ? JSON.parse(fs.readFileSync(path.join(gp, 'group_info.json'), 'utf8')) : {};
      const name = info.name || (info.members || []).map((m) => m.name).filter((n) => !self.includes(n)).join(', ') || g;
      const others = (info.members || []).filter((m) => !mine.includes((m.email || '').toLowerCase()) && m.user_type === 'Human').map((m) => m.name);
      const label = g.startsWith('DM ') ? (others.length ? `DM with ${others[0]}` : 'DM') : `Space: ${others.slice(0, 3).join(', ') || g}`;
      for (const [i, m] of (JSON.parse(fs.readFileSync(mf, 'utf8')).messages || []).entries()) {
        const ms = when(m.created_date);
        const day = dayOfText(m.created_date);
        if (!Number.isFinite(ms) && !day) continue;
        yield {
          id: `${g}:${i}`, kind: 'message', ...(Number.isFinite(ms) ? { time: ms } : { day }),
          thread: `Google Chat: ${name} (${g})`, author: m.creator?.name || '?', text: m.text || '',
          attachments: (m.attached_files || []).map((a) => ({ type: 'file', label: '[file]', ...(a.export_name ? { path: path.join(gp, a.export_name) } : {}) })),
          data: { label, day },
          ref: { file: ctx.rel(mf), locator: `message ${i + 1}` },
        };
      }
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) (by.get(r.thread) || by.set(r.thread, []).get(r.thread)).push(r);
    return [...by.values()].map((rs) => ({ label: 'Google Chat', aside: rs[0].data.label, text: `${rs.length} message${rs.length > 1 ? 's' : ''}`, ref: { file: rs[0].ref.file } }));
  },
};
