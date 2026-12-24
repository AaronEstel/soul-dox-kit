// Facebook Dating messages, from the Facebook download (JSON): your_facebook_activity/dating/messages/*.json, one
// file a match. The export keeps only the owner's side and names no one ("Dating user"), so each match is known by
// the day the owner first wrote. Timeline: a line a day a match; source-dump.js prints the messages (identifiers
// masked: phone numbers were swapped here).

const fs = require('fs');
const path = require('path');
const { manyRoots } = require('../scripts/lib/export-roots');

const dir = (ctx) => path.join(ctx.exportRoot || path.join(ctx.RAW, 'facebook', 'extracted'), 'your_facebook_activity', 'dating', 'messages');
const fix = (s) => (s && /[\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s || '');
const { localStamp } = require('../scripts/lib/local-time');

// read from the full download and from each scheduled export beside it (scripts/lib/export-roots.js)
module.exports = manyRoots({
  id: 'facebook-dating',
  name: 'Facebook Dating',
  describe: 'Facebook → Settings → Download your information (JSON, all time); unzip into _raw/facebook/extracted/',
  folder: 'facebook/extracted/your_facebook_activity/dating',
  family: 'facebook',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'label',
  dump: { message: 'thread' },
  maskDump: true,

  *read(ctx) {
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.endsWith('.json')).sort()) {
      let j; try { j = JSON.parse(fs.readFileSync(path.join(dir(ctx), f), 'utf8')); } catch { continue; }
      const msgs = (j.messages || []).filter((m) => m.timestamp && m.body).sort((a, b) => a.timestamp - b.timestamp);
      if (!msgs.length) continue;
      const match = `a match first written to ${localStamp(msgs[0].timestamp * 1000).day}`;
      for (const [i, m] of msgs.entries()) {
        yield { id: `${f}:${m.timestamp}:${i}`, kind: 'message', time: m.timestamp * 1000, thread: `Facebook Dating: ${match}`, author: ctx.config.owner.name,
          text: fix(m.body), data: { match }, ref: { file: ctx.rel(path.join(dir(ctx), f)) } };
      }
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) (by.get(r.data.match) || by.set(r.data.match, []).get(r.data.match)).push(r);
    return [...by.entries()].map(([match, rs]) => ({ label: `Facebook Dating: ${match}`, aside: `${rs.length} sent; their side isn't in the export`, ref: rs[0].ref, time: Math.min(...rs.map((r) => r.time)) }));
  },
}, 'facebook');
