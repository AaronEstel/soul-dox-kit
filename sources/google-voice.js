// Google Voice calls and voicemails, from Google Takeout (_raw/google/extracted/Takeout/Voice/Calls/: one page per
// call, "<number> - <Type> - <time>.html", a voicemail's recording beside it). Numbers resolve to names through
// Google Contacts (Takeout/Contacts/All Contacts/All Contacts.vcf); unresolved numbers are masked on write. A
// voicemail's recording is a voice attachment, so its transcript is quoted once transcribe-audio.py has run (codes
// and numbers said aloud masked). A call already in a day file is found by its type and time, which survive masking.

const fs = require('fs');
const path = require('path');
const { transcript } = require('../scripts/lib/voice');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Voice', 'Calls');
const norm = (n) => n.replace(/^\+?1?(\d{10})$/, '$1');
function contacts(ctx) {
  const f = path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Contacts', 'All Contacts', 'All Contacts.vcf');
  const map = {};
  if (!fs.existsSync(f)) return map;
  for (const card of fs.readFileSync(f, 'utf8').split('BEGIN:VCARD').slice(1)) {
    const name = (card.match(/^FN:(.+)$/m) || [])[1];
    if (!name) continue;
    for (const [, t] of card.matchAll(/^TEL[^:]*:(.+)$/gm)) { const tel = t.replace(/[\s\-().]/g, ''); if (norm(tel).length >= 10) map[norm(tel)] = name.trim(); map[tel] = name.trim(); }
  }
  return map;
}
// "PT41S", "PT1M23S" in the page -> "41s", "1m 23s"
function duration(html) {
  const m = html.match(/title="PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/);
  if (!m) return null;
  const h = +(m[1] || 0), min = +(m[2] || 0), s = +(m[3] || 0);
  return h ? `${h}h ${min}m` : min ? `${min}m ${s}s` : `${s}s`;
}

module.exports = {
  id: 'google-voice',
  name: 'Google Voice',
  describe: 'Google Takeout → Voice (and Contacts, for names); unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Voice',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  dump: 'posts',
  maskDump: true,

  *read(ctx) {
    const names = contacts(ctx);
    for (const f of fs.readdirSync(dir(ctx)).filter((f) => f.endsWith('.html'))) {
      const m = f.match(/^(\+?\d+)\s+-\s+(\w+)\s+-\s+(\d{4}-\d{2}-\d{2})T(\d{2})_(\d{2})_(\d{2})Z/);
      if (!m) continue;
      const [, num, type, date, hh, mm, ss] = m;
      const who = names[norm(num)] || names[num] || num;
      const audio = path.join(dir(ctx), f.replace(/\.html$/, '.mp3'));
      yield {
        id: f, kind: 'call', time: Date.parse(`${date}T${hh}:${mm}:${ss}Z`),
        thread: `Google Voice: ${type} call ${type === 'Placed' ? 'to' : 'from'} ${who}`, text: '',
        attachments: type === 'Voicemail' && fs.existsSync(audio) ? [{ type: 'voice', path: audio, label: '[voicemail]' }] : [],
        data: { type, who, len: duration(fs.readFileSync(path.join(dir(ctx), f), 'utf8')), key: f.replace(/^.*? - (\w+ - [^ ]+)\.html$/, '$1'), audio, day: date },
        ref: { file: ctx.rel(path.join(dir(ctx), f)) },
      };
    }
  },

  lines(records, ctx) {
    return records.map((r) => {
      const heard = r.data.type === 'Voicemail' && transcript(r.data.audio);
      const said = heard && !/^Welcome to Google Voice/i.test(heard) ? heard : null;   // not the service's own greeting
      const quote = said ? `"${ctx.scrub(said).replace(/\b(?!(?:19|20)\d\d\b)\d[\d -]{2,}\d\b/g, '[number]')}"` : '';
      return { label: 'Google Voice', text: `${r.data.type} call ${r.data.type === 'Placed' ? 'to' : 'from'} ${r.data.who}${r.data.len ? ` (${r.data.len})` : ''}${quote ? `: ${quote}` : ''}`, ref: r.ref, seenAs: [r.data.key] };
    });
  },
};
