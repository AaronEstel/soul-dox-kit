// Google Voice calls, voicemails and texts, from Google Takeout (_raw/google/extracted/Takeout/Voice/Calls/: one page
// per call, "<number or contact's name> - <Type> - <time>.html", a voicemail's recording beside it; a "Text" page
// and a "Group Conversation - <time>.html" page hold a conversation's messages). Numbers resolve to names through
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

const unescape = (t) => t.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
// The messages of a Text or Group Conversation page: who (the contact's name, or the number), when and what
function messages(html, names) {
  const person = (cite) => {
    const fn = unescape((cite.match(/class="fn">([^<]*)</) || [])[1] || '');
    const tel = ((cite.match(/href="tel:([^"]*)"/) || [])[1] || '').replace(/[\s\-().]/g, '');
    return fn || names[norm(tel)] || names[tel] || tel || 'someone';
  };
  const among = [...((html.match(/<div class="participants">([\s\S]*?)<\/div>/) || [])[1] || '').matchAll(/<cite[\s\S]*?<\/cite>/g)].map((m) => person(m[0]));
  const said = [...html.matchAll(/<div class="message">[\s\S]*?title="([^"]+)"[\s\S]*?(<cite[\s\S]*?<\/cite>)[\s\S]*?<q>([\s\S]*?)<\/q>/g)]
    .map(([, at, cite, q]) => ({ time: Date.parse(at), from: person(cite), text: unescape(q) }));
  return { among, said };
}
const cut = (t, max = 140) => { const one = t.replace(/\s+/g, ' '); return one.length <= max ? one : `${one.slice(0, max).replace(/\s+\S*$/, '')}…`; };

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
      // a saved contact's page is named for the contact, anyone else's for the number; a group conversation's for neither
      // (a long name cuts the file name short, mid-time: the page itself has the time)
      const m = f.match(/^(?:(.+?)\s+-\s+)?(Placed|Received|Missed|Voicemail|Text|Group Conversation)\s+-\s+(\d{4}-\d{2}-\d{2})T([\d_]*)/);
      if (!m) continue;
      const [, num = '', type, date] = m;
      const who = names[norm(num)] || names[num] || num;
      const key = f.replace(/^.*? - (\w+ - [^ ]+)\.html$/, '$1');
      const ref = { file: ctx.rel(path.join(dir(ctx), f)) };
      const html = fs.readFileSync(path.join(dir(ctx), f), 'utf8');
      const [hh, mm, ss] = m[4].split('_');
      const at = /^\d\d_\d\d_\d\d$/.test(m[4]) ? Date.parse(`${date}T${hh}:${mm}:${ss}Z`) : Date.parse((html.match(/class="published" title="([^"]+)"/) || [])[1]);
      if (!at) continue;
      if (type === 'Text' || type === 'Group Conversation') {
        const page = messages(html, names);
        if (!page.said.length) continue;
        const others = [...new Set([...(who ? [who] : []), ...page.among])].join(', ') || 'someone';
        yield {
          id: f, kind: 'message', time: page.said[0].time || at,
          thread: `Google Voice: texts with ${others}`,
          text: page.said.map((x) => `${x.from}: ${x.text}`).join('\n'),
          data: { type, who: others, n: page.said.length, first: page.said[0].text, key, day: date },
          ref,
        };
        continue;
      }
      const audio = path.join(dir(ctx), f.replace(/\.html$/, '.mp3'));
      yield {
        id: f, kind: 'call', time: at,
        thread: `Google Voice: ${type} call ${type === 'Placed' ? 'to' : 'from'} ${who}`, text: '',
        attachments: type === 'Voicemail' && fs.existsSync(audio) ? [{ type: 'voice', path: audio, label: '[voicemail]' }] : [],
        data: { type, who, len: duration(html), key, audio, day: date },
        ref,
      };
    }
  },

  lines(records, ctx) {
    return records.map((r) => {
      if (r.kind === 'message') return { label: 'Google Voice', text: `${r.data.type === 'Text' ? 'Text' : 'Group text'} with ${r.data.who}${r.data.n > 1 ? ` (${r.data.n} messages)` : ''}: "${cut(ctx.scrub(r.data.first))}"`, ref: r.ref, seenAs: [r.data.key] };
      const heard = r.data.type === 'Voicemail' && transcript(r.data.audio);
      const said = heard && !/^Welcome to Google Voice/i.test(heard) ? heard : null;   // not the service's own greeting
      const quote = said ? `"${ctx.scrub(said).replace(/\b(?!(?:19|20)\d\d\b)\d[\d -]{2,}\d\b/g, '[number]')}"` : '';
      return { label: 'Google Voice', text: `${r.data.type} call ${r.data.type === 'Placed' ? 'to' : 'from'} ${r.data.who}${r.data.len ? ` (${r.data.len})` : ''}${quote ? `: ${quote}` : ''}`, ref: r.ref, seenAs: [r.data.key] };
    });
  },
};
