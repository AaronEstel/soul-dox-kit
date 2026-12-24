// Gemini conversations, from Google Takeout's My Activity (_raw/google/extracted/Takeout/My Activity/Gemini Apps/
// MyActivity.html): each entry is a prompt, the files attached to it (saved beside the page) and Gemini's reply.
// sources/google-activity.js already makes the day's "Gemini (N prompts)" line from the same page, with each
// prompt cut short; this keeps the whole prompt and the reply as records, for source-dump.js, the viewer and search,
// and makes no lines of its own. The export doesn't say where one conversation ends and the next begins, so a
// day's prompts read as one thread.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'My Activity', 'Gemini Apps');
const file = (ctx) => path.join(dir(ctx), 'MyActivity.html');
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const DATE = /([A-Z][a-z]{2}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}):(\d{2})\s?([AP]M)(?:\s([A-Z]{2,5})\b)?[^<]*/;
// the label is the export day's fixed offset, not the entry's own (see sources/google-activity.js)
const FIXED = { UTC: 0, GMT: 0, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8, HST: -10, BST: 1, CET: 1, CEST: 2 };
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;|&emsp;/g, ' ').replace(/[  ]/g, ' ');
// html to plain text, paragraphs and list items on their own lines
const plain = (h) => decode(h.replace(/<(?:br|\/p|\/li|\/h\d|\/tr|\/div)\s*\/?>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
// a wall-clock time in `zone` -> UTC ms (the page writes times in the account's zone)
function utc(y, mo, d, h, mi, s, zone) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const want = Date.UTC(y, mo, d, h, mi, s);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((x) => [x.type, +x.value]));
    guess += want - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, s);
  }
  return guess;
}
const kindOf = (name) => (/\.(png|jpe?g|webp|gif|heic)$/i.test(name) ? 'photo' : /\.(mp4|mov|webm)$/i.test(name) ? 'video' : /\.(mp3|wav|m4a|ogg)$/i.test(name) ? 'audio' : 'file');
const CAP = 12000;

module.exports = {
  id: 'gemini',
  name: 'Gemini conversations',
  describe: 'Google Takeout → My Activity (HTML), with Gemini Apps activity on; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/My Activity/Gemini Apps',
  family: 'google-activity',
  detect: (ctx) => fs.existsSync(file(ctx)),
  dedupe: 'label',
  dump: 'thread',

  *read(ctx) {
    const html = fs.readFileSync(file(ctx), 'utf8');
    const ref = { file: ctx.rel(file(ctx)) };
    const seen = new Map();
    for (const cell of html.split('<div class="outer-cell').slice(1)) {
      const body = (cell.match(/mdl-typography--body-1">([\s\S]*?)<\/div><div class="content-cell/) || cell.match(/mdl-typography--body-1">([\s\S]*?)<\/div>/) || [])[1];
      if (!body || !/^\s*Prompted\b/.test(body)) continue;
      const at = body.match(DATE);
      if (!at) continue;
      const hour = (+at[4] % 12) + (at[7] === 'PM' ? 12 : 0);
      const time = (at[8] || '') in FIXED ? Date.UTC(+at[3], MONTHS[at[1]], +at[2], hour, +at[5], +at[6]) - FIXED[at[8]] * 3600e3 : utc(+at[3], MONTHS[at[1]], +at[2], hour, +at[5], +at[6], ctx.config.timezone);
      const before = body.slice(0, at.index), after = body.slice(at.index + at[0].length);
      const cut = before.search(/<br>Attached \d+ files?\./);
      const prompt = plain((cut >= 0 ? before.slice(0, cut) : before).replace(/^\s*Prompted\s*/, ''));
      const attachments = cut < 0 ? [] : [...before.slice(cut).matchAll(/<a href="([^"]+)">([^<]*)<\/a>/g)].filter((m) => !/^https?:/.test(m[1]))
        .map((m) => { const p = path.join(dir(ctx), decodeURIComponent(m[1])); const type = kindOf(m[2] || m[1]); return { type, ...(fs.existsSync(p) ? { path: p } : {}), ...(type === 'file' ? { label: `[file: ${decode(m[2])}]` } : {}) }; });
      const made = (after.match(/<img /g) || []).length;
      let reply = plain(after);
      if (reply.length > CAP) reply = `${reply.slice(0, CAP)}\n…[${reply.length - CAP} more characters]`;
      const k = (seen.get(time) || 0) + 1;
      seen.set(time, k);
      const id = `${time}${k > 1 ? `:${k}` : ''}`;
      if (prompt || attachments.length) yield { id: `${id}:prompt`, kind: 'message', time, thread: 'Gemini', author: ctx.config.owner.name, text: prompt, attachments, ref };
      if (reply || made) yield { id: `${id}:reply`, kind: 'message', time: time + 1000, thread: 'Gemini', author: 'Gemini', text: [reply, made ? `[${made} generated image${made > 1 ? 's' : ''}]` : ''].filter(Boolean).join('\n'), ref };
    }
  },

  lines() { return []; },   // google-activity's "Gemini (N prompts)" line stands for the day
};
