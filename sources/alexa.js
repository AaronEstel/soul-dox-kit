// Amazon Alexa voice requests, from the Amazon data export (Alexa NLU intents), as
// _raw/amazon/extracted/Alexa/Intent-1.csv. One record per request. Timeline: a line per call, and one a day for
// the rest, listing what was asked (device control and timers left out of the list when there's anything else).

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, 'amazon', 'extracted', 'Alexa', 'Intent-1.csv');
function parseCsv(text) {
  const rows = [];
  let head = null, i = 0;
  const field = () => {
    if (text[i] === '"') { i++; let v = ''; while (i < text.length) { if (text[i] === '"' && text[i + 1] === '"') { v += '"'; i += 2; } else if (text[i] === '"') { i++; break; } else v += text[i++]; } return v; }
    let v = ''; while (i < text.length && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') v += text[i++]; return v.trim();
  };
  while (i < text.length) {
    const fields = [];
    while (i < text.length && text[i] !== '\n' && text[i] !== '\r') { fields.push(field()); if (text[i] === ',') i++; }
    while (i < text.length && (text[i] === '\n' || text[i] === '\r')) i++;
    if (!fields.length || (fields.length === 1 && fields[0] === '')) continue;
    if (!head) { head = fields; continue; }
    rows.push(Object.fromEntries(head.map((h, j) => [h, fields[j] ?? ''])));
  }
  return rows;
}
// device control and timers: not worth listing
const CONTROL = /^(computer\s+)?(off|stop|pause|resume|cancel|mute|unmute|play music|music (off|on|stop)|volume \d+|timer off|is it (off|on)|how much longer( on timer)?|shuffle my liked songs|next( song)?|previous( song)?|louder|softer|quieter)\s*$/i;
const TIMER = /^(computer\s+)?(start a\s+)?(\w+ )+minutes?( timer( i guess)?)?$/i;
const noise = (u) => { const s = u.trim().toLowerCase(); return s.length < 4 || CONTROL.test(s) || (TIMER.test(s) && s.length < 35); };
const clean = (u) => u.replace(/^computer\s+/i, '').trim();   // the wake word
const titles = (items, max = 3) => { const u = [...new Set(items.map(clean))]; return u.length <= max ? u.map((x) => `"${x}"`).join(', ') : `${u.slice(0, max).map((x) => `"${x}"`).join(', ')} (+ ${u.length - max} more)`; };

module.exports = {
  id: 'alexa',
  name: 'Alexa',
  describe: 'amazon.com → Request your data (Alexa); the NLU intents file goes in _raw/amazon/extracted/Alexa/Intent-1.csv',
  folder: 'amazon/extracted/Alexa',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const ref = { file: ctx.rel(file(ctx)) };
    for (const [i, r] of parseCsv(fs.readFileSync(file(ctx), 'utf8').replace(/﻿/, '')).entries()) {
      const ts = r['Utterance Creation Date'];
      if (!ts) continue;
      yield { id: `${i}`, kind: (r['Contact Name'] || '').trim() ? 'call' : 'request', day: ts.slice(0, 10), text: r['Utterance text'] || '', data: { contact: (r['Contact Name'] || '').trim() }, ref };
    }
  },

  lines(records) {
    const out = [];
    for (const r of records.filter((r) => r.kind === 'call')) {
      const names = [...new Set(r.data.contact.replace(/[[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean))].join(', ');
      out.push({ label: 'Alexa call', text: `${clean(r.text)} → ${names}`, ref: r.ref });
    }
    const asks = records.filter((r) => r.kind === 'request').map((r) => r.text);
    if (asks.length) {
      const notable = asks.filter((u) => !noise(u));
      out.push({ label: 'Alexa', text: `${asks.length === 1 ? '1 voice query' : `${asks.length} voice queries`} — ${titles(notable.length ? notable : asks.slice(0, 3))}`, ref: records[0].ref });
    }
    return out;
  },
};
