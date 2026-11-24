// Beeminder, as its Android app kept it: an old phone's adb backup (config.devices.adbBackup, unpacked under
// _raw/<dir>/extracted/apps/) has the app's cache of every goal and its datapoints, in
// com.beeminder.beeminder/f/beeminder/<user>/<goal>.json and <goal>_datapoints.json. A datapoint is a day, a value
// and a comment. One record per datapoint the owner or an integration entered; Beeminder's own (a goal's starting
// point, a reset, the "pessimistic presumption" it enters for a day with no report) are left out.
// Timeline: one line a day, each goal with the day's value and what was written beside it:
//   **Beeminder**: 750Words 750; Gratitude 1 ("a quiet morning"); Trello: To-Do at 12
// A goal that counts up by itself (an odometer: Trello's card count) shows where it stood, the rest the day's sum.

const fs = require('fs');
const path = require('path');

function userDirs(ctx) {
  const b = (ctx.config.devices || {}).adbBackup;
  const base = b && path.join(ctx.RAW, b.dir, 'extracted', 'apps', 'com.beeminder.beeminder', 'f', 'beeminder');
  if (!base || !fs.existsSync(base)) return [];
  return fs.readdirSync(base).map((u) => path.join(base, u)).filter((u) => fs.statSync(u).isDirectory());
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const OWN = /^(?:initial datapoint|reset road|PESSIMISTIC PRESUMPTION)/i;                // Beeminder's entries, not the owner's
const AUTO = /^(?:Auto-entered (?:via|from)|via Tasker|via \w+ at \d)/i;                   // an integration's note, not words
const num = (v) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));

module.exports = {
  id: 'beeminder',
  name: 'Beeminder',
  describe: "the Beeminder app's cache in an old Android phone's adb backup (config.devices.adbBackup): nothing to request",
  folder: (ctx) => [((ctx.config.devices || {}).adbBackup || {}).dir].filter(Boolean),
  detect: (ctx) => userDirs(ctx).length > 0,
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    for (const dir of userDirs(ctx)) {
      for (const f of fs.readdirSync(dir).filter((f) => /_datapoints\.json$/.test(f)).sort()) {
        const goal = readJson(path.join(dir, f.replace(/_datapoints\.json$/, '.json'))) || {};
        const slug = goal.slug || f.replace(/_datapoints\.json$/, '');
        const file = ctx.rel(path.join(dir, f));
        for (const p of readJson(path.join(dir, f)) || []) {
          const said = (p.comment || '').trim();
          if (!p.timestamp || OWN.test(said)) continue;
          yield {
            id: `${slug}:${p.id || p.timestamp}`, kind: 'datapoint',
            day: new Date(p.timestamp * 1000).toISOString().slice(0, 10),   // the day the point is for, as Beeminder stamps it
            text: AUTO.test(said) ? '' : said,
            data: { goal: (goal.title || slug).trim(), slug, value: p.value, odometer: !!goal.odom || goal.goal_type === 'biker', entered: p.updated_at || null },
            ref: { file },
          };
        }
      }
    }
  },

  lines(records) {
    const goals = new Map();
    for (const r of records) (goals.get(r.data.slug) || goals.set(r.data.slug, []).get(r.data.slug)).push(r);
    const parts = [];
    for (const rs of goals.values()) {
      rs.sort((a, b) => (a.data.entered || 0) - (b.data.entered || 0));
      const g = rs[0].data;
      const value = g.odometer ? rs.at(-1).data.value : rs.reduce((t, r) => t + (r.data.value || 0), 0);
      const notes = [...new Set(rs.map((r) => r.text).filter(Boolean))];
      if (!value && !notes.length) continue;   // a zero with nothing said: no report that day
      parts.push(`${g.goal} ${g.odometer ? 'at ' : ''}${num(value)}${notes.length ? ` (${notes.map((n) => `"${n}"`).join(', ')})` : ''}`);
    }
    return parts.length ? [{ label: 'Beeminder', text: parts.join('; '), ref: { file: records[0].ref.file } }] : [];
  },
};
