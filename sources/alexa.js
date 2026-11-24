// Amazon Alexa voice requests, from the Amazon data export ("Request your data", all categories), unzipped into
// _raw/amazon/extracted/:
//   Additional Data/Alexa_*/Audio and Transcription/recognitionData-*.csv   every recording Amazon kept: what was
//       heard, whose voice profile it matched, when, what Alexa answered (a row per answer) and the recording's name
//   Alexa/Intent-1.csv (or Additional Data/Alexa_*/Alexa/NLU/Intent-*.csv)  the requests Alexa understood as an
//       intent, a subset of the above: adds who a call was to
// One record per request. Timeline: a line per call, and one a day for the rest, listing what was asked (device
// control and timers left out of the list when there's anything else) and whose voice it was where Alexa knew.

const fs = require('fs');
const path = require('path');

const root = (ctx) => path.join(ctx.RAW, 'amazon', 'extracted');
// the files named `name` (a regular expression) in the Alexa folders, each export part's under its `under` folders
function found(ctx, under, name) {
  const out = [];
  const more = path.join(root(ctx), 'Additional Data');
  const tops = [path.join(root(ctx), 'Alexa'), ...(fs.existsSync(more) ? fs.readdirSync(more).filter((d) => /^Alexa_\d+$/.test(d)).sort().map((d) => path.join(more, d, ...under)) : [])];
  for (const dir of tops) if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir).sort()) if (name.test(f)) out.push(path.join(dir, f));
  return out;
}
const intents = (ctx) => found(ctx, ['Alexa', 'NLU'], /^Intent-\d+\.csv$/);
const heard = (ctx) => found(ctx, ['Audio and Transcription'], /^recognitionData-\d+\.csv$/);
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
const WAKE = /^(?:computer|alexa|echo|amazon)\b[\s,]*/i;
// lights, volume, alarms and the like, said to either wake word
const HOUSE = /^(?:(?:turn|switch|shut) (?:on|off|up|down)\b.*|(?:turn|switch|shut) (?:the |my |all (?:the )?)?[\w ]{0,25}(?:on|off|up|down)|(?:lights?|lamp|fan|music|sound|alarm|tv|volume)(?: \w+){0,2} (?:on|off|up|down)(?: everywhere)?|volume \w+|play|stop|off|(?:louder|quieter|softer|snooze|skip|shut up|be quiet|never ?mind|thank you|thanks|yes|no|what|hello|hey|good ?night|good morning))$/i;
const noise = (u) => { const s = u.trim().toLowerCase().replace(WAKE, ''); return HOUSE.test(s) || s.length < 4 || CONTROL.test(s) || (TIMER.test(s) && s.length < 35); };
const clean = (u) => u.replace(WAKE, '').trim();   // the wake word
const titles = (items, max = 5) => { const u = [...new Set(items.map(clean).filter(Boolean))]; return u.length <= max ? u.map((x) => `"${x}"`).join(', ') : `${u.slice(0, max).map((x) => `"${x}"`).join(', ')} (+ ${u.length - max} more)`; };

module.exports = {
  id: 'alexa',
  name: 'Alexa',
  describe: 'amazon.com → Request your data (all categories); unzip every zip into _raw/amazon/extracted/ (Alexa is under Additional Data/Alexa_*)',
  folder: ['amazon/extracted/Alexa', 'amazon/extracted/Additional Data'],
  detect: (ctx) => intents(ctx).length > 0 || heard(ctx).length > 0,
  dedupe: 'line',
  dump: false,

  *read(ctx) {
    const rows = (f) => parseCsv(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
    const key = (ms, text) => `${ms}|${(text || '').trim().toLowerCase()}`;
    // the intents, by time and words: who a call was to
    const understood = new Map();
    for (const f of intents(ctx)) for (const r of rows(f)) {
      const ms = Date.parse(r['Utterance Creation Date']);
      if (ms && !understood.has(key(ms, r['Utterance text']))) understood.set(key(ms, r['Utterance text']), { contact: (r['Contact Name'] || '').trim(), text: r['Utterance text'] || '', ms, file: f });
    }
    // the recordings: a row per answer, so gather them by recording
    const seen = new Set();
    for (const f of heard(ctx)) {
      const by = new Map();
      for (const r of rows(f)) {
        const ms = Date.parse(r['Interaction Timestamp']);
        if (!ms || !r.Transcription || /^Data Not Available$/i.test(r.Transcription.trim())) continue;   // heard, not made out
        const id = r.File || key(ms, r.Transcription);
        const g = by.get(id) || by.set(id, { ms, text: r.Transcription.trim(), who: /^Data Not Available$/i.test(r['Profile Name'] || '') ? '' : (r['Profile Name'] || '').trim(), answers: [] }).get(id);
        const said = (r['Alexa Response'] || '').trim();
        if (said && !/^Not Applicable$/i.test(said) && !g.answers.includes(said)) g.answers.push(said);
      }
      for (const [id, g] of by) {
        const k = key(g.ms, g.text);
        if (seen.has(id)) continue;
        seen.add(id); seen.add(k);
        const contact = understood.get(k)?.contact || '';
        yield { id, kind: contact ? 'call' : 'request', time: g.ms, ...(g.who ? { author: g.who } : {}), text: g.text, data: { contact, who: g.who, answer: g.answers.join(' ') }, ref: { file: ctx.rel(f), locator: id } };
      }
    }
    // requests only the intents have (an export without the recordings)
    for (const [k, u] of understood) {
      if (seen.has(k)) continue;
      yield { id: `intent:${k}`, kind: u.contact ? 'call' : 'request', time: u.ms, text: u.text, data: { contact: u.contact, who: '', answer: '' }, ref: { file: ctx.rel(u.file) } };
    }
  },

  lines(records) {
    const out = [];
    for (const r of records.filter((r) => r.kind === 'call')) {
      const names = [...new Set(r.data.contact.replace(/[[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean))].join(', ');
      out.push({ label: 'Alexa call', text: `${clean(r.text)} → ${names}`, ref: r.ref });
    }
    const reqs = records.filter((r) => r.kind === 'request').sort((a, b) => a.time - b.time);
    const asks = reqs.map((r) => r.text);
    if (asks.length) {
      const notable = asks.filter((u) => !noise(u));
      const listed = titles(notable.length ? notable : asks.slice(0, 3));
      const voices = new Map();
      for (const r of reqs) if (r.data.who) voices.set(r.data.who, (voices.get(r.data.who) || 0) + 1);
      const whose = voices.size ? ` (${[...voices].sort((a, b) => b[1] - a[1]).map(([w, k]) => `${w} ${k}`).join(', ')})` : '';
      out.push({ label: 'Alexa', text: `${asks.length === 1 ? '1 voice query' : `${asks.length} voice queries`}${whose}${listed ? ` — ${listed}` : ''}`, ref: reqs[0].ref });
    }
    return out;
  },
};
