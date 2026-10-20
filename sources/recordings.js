// Voice recordings that aren't messages (a phone's recorder app, a camera's audio notes), from the folders in
// config.recordings: [{ dir: 'old-devices/pixel/Recorder', label: 'the Pixel', match: '\\.(m4a|amr)$', dateNote }].
// One record per recording, on the day it was made (the file's modified time; dateNote is added for a folder whose
// times aren't that). Each is a voice attachment, so media-list.js --transcribe covers it; a recording carried over
// to a later phone (same name and size) is listed once.

const fs = require('fs');
const path = require('path');
const { transcript } = require('../scripts/lib/voice');

const AUDIO = /\.(amr|m4a|mp3|wav|ogg|opus|aac|3gp|3ga|awb)$/i;
const oneLine = (s, max) => (s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, '')}…` : s);

module.exports = {
  id: 'recordings',
  name: 'Voice recordings',
  describe: 'recorder folders copied from phones and cameras, listed in config.recordings',
  folder: (ctx) => (ctx.config.recordings || []).map((r) => r.dir),
  detect: (ctx) => (ctx.config.recordings || []).length > 0,
  dedupe: 'label',
  dump: 'posts',

  *read(ctx) {
    const seen = new Set();
    for (const { dir, label, match, dateNote } of ctx.config.recordings) {
      const root = path.join(ctx.RAW, dir);
      if (!fs.existsSync(root)) continue;
      const re = match ? new RegExp(match, 'i') : AUDIO;
      for (const f of fs.readdirSync(root).filter((f) => re.test(f) && AUDIO.test(f)).sort()) {
        const file = path.join(root, f), st = fs.statSync(file);
        if (seen.has(`${f}|${st.size}`)) continue;
        seen.add(`${f}|${st.size}`);
        yield {
          id: `${dir}/${f}`, kind: 'recording', time: st.mtimeMs,
          thread: `Voice recording: ${f.replace(/\.[^.]+$/, '')}${label ? ` (${label})` : ''}`, text: '',
          attachments: [{ type: 'voice', path: file, label: '[recording, no words transcribed]' }],
          data: { name: f.replace(/\.[^.]+$/, ''), label, dateNote },
          ref: { file: `_raw/${dir.replace(/\\/g, '/')}/${f}` },
        };
      }
    }
  },

  lines(records) {
    return records.map((r) => {
      const t = transcript(r.attachments[0].path);
      // long digit runs in a transcript are read-out numbers (phone, account); years stay
      const what = t ? `"${oneLine(t, 600).replace(/\b(?!(?:19|20)\d\d\b)\d[\d -]{2,}\d\b/g, '[number]')}"` : 'no words transcribed';
      return { time: r.time, label: `Voice recording: ${r.data.name}`, after: r.data.label ? ` (${r.data.label})` : '', text: `${what}${r.data.dateNote ? `. ${r.data.dateNote}` : ''}`, ref: r.ref };
    });
  },
};
