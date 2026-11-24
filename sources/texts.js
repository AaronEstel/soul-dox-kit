// Text messages and calls from phones: the LG feature phone's own export (config.devices.lgSms; lib/lg-sms.js)
// and Android phones exported with SMS Import / Export (config.devices.smsExports; lib/android-sms.js, which also
// skips a phone's messages from before it was handed over). Numbers are identifiers and stay in _raw.
// Timeline: one "**Texts: Name**" line per conversation per day and one "**Calls: Name**" per person per day,
// leaving out short codes and unknown numbers; source-dump.js has every message, masked. A picture message's
// pictures, videos and audio are attachments, with their files where the export saved them (sms-ie/data/).

const fs = require('fs');
const path = require('path');
const { localStamp } = require('../scripts/lib/local-time');
const { loadLgTexts } = require('../scripts/lib/lg-sms');
const { loadAndroidTexts, loadAndroidCalls, KNOWN } = require('../scripts/lib/android-sms');

const hhmm = (ms) => localStamp(ms).time;
const KIND = { image: 'photo', video: 'video', audio: 'voice', file: 'file' };

module.exports = {
  id: 'texts',
  name: 'Texts and calls',
  describe: 'phones: config.devices.lgSms and config.devices.smsExports (see lib/lg-sms.js and lib/android-sms.js)',
  folder: (ctx) => [...((ctx.config.devices || {}).smsExports || []).map((x) => x.rel), (ctx.config.devices || {}).lgSms],
  detect(ctx) { return this.folder(ctx).some((f) => f && fs.existsSync(path.join(ctx.RAW, f))); },
  dedupe: 'label',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: 'posts',
  maskDump: true,

  *read(ctx) {
    const owner = ctx.config.owner.name;
    const groupName = (people) => {
      const known = people.filter((p) => KNOWN(p) && p !== owner);
      if (!known.length) return null;
      const shown = known.slice(0, 3), others = people.length - shown.length;
      if (others > 0) return `${shown.join(', ')} and ${others} other${others > 1 ? 's' : ''}`;
      return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
    };
    for (const [i, t] of loadLgTexts(ctx.RAW).entries()) {
      const who = t.people.join(' and ');
      const known = t.people.filter((p) => p !== 'an unknown number' && p !== null);
      yield { id: `lg:${i}`, kind: 'text', time: t.ms, thread: `Text ${t.sent ? `to ${who}` : `from ${who}`}`, text: t.text || '(empty)',
        data: { conversation: known.length ? (known.length > 1 ? known.join(' and ') : known[0]) : null }, ref: { file: `_raw/${t.file}` } };
    }
    for (const [i, t] of loadAndroidTexts(ctx.RAW).entries()) {
      const group = t.people.length > 1 ? ` (group: ${t.people.join(', ')})` : '';
      yield { id: `sms:${i}`, kind: 'text', time: t.ms,
        thread: t.sent ? `Text to ${t.people.join(', ') || owner}` : `Text from ${t.from}${group}`,
        text: t.text || (t.attachments.length ? '' : '(no text)'), attachments: t.attachments.map((a, k) => ({ type: KIND[a] || 'file', label: `[${a}]`, ...(t.files && t.files[k] ? { path: t.files[k] } : {}) })),
        shadowed: t.people.every((p) => p === 'a short code'),
        data: { conversation: groupName(t.people), android: true }, ref: { file: `_raw/${t.file}` } };
    }
    for (const [i, c] of loadAndroidCalls(ctx.RAW).entries()) {
      const len = c.seconds ? `, ${c.seconds < 60 ? `${c.seconds} s` : `${Math.round(c.seconds / 60)} min`}` : '';
      yield { id: `call:${i}`, kind: 'call', time: c.ms, thread: `Call with ${c.person} (${c.type}${len})`, text: '',
        shadowed: c.type === 'blocked',
        data: { person: KNOWN(c.person) && c.person !== owner && c.type !== 'blocked' ? c.person : null, type: c.type, seconds: c.seconds }, ref: { file: `_raw/${c.file}` } };
    }
  },

  lines(records) {
    const texts = new Map(), calls = new Map();
    for (const r of records) {
      if (r.kind === 'text' && r.data.conversation) {
        const g = texts.get(r.data.conversation) || texts.set(r.data.conversation, { first: r, n: 0 }).get(r.data.conversation);
        g.n++;
      } else if (r.kind === 'call' && r.data.person) {
        const g = calls.get(r.data.person) || calls.set(r.data.person, { first: r, talked: 0, seconds: 0, missed: 0 }).get(r.data.person);
        if (['incoming', 'outgoing', 'answered elsewhere'].includes(r.data.type) && r.data.seconds > 0) { g.talked++; g.seconds += r.data.seconds; } else g.missed++;
      }
    }
    const out = [];
    // a contact renamed since the last run gives the conversation a new label, so a line already there in the
    // same minute counts as this one (as the phone parsers did)
    const minute = (r, what) => (r.data.android ? [`- [${hhmm(r.time)}] **${what}:`] : []);
    for (const [name, g] of texts) out.push({ time: g.first.time, label: `Texts: ${name}`, aside: `${g.n} message${g.n > 1 ? 's' : ''}`, ref: g.first.ref, seenAs: minute(g.first, 'Texts') });
    for (const [person, g] of calls) {
      const parts = [];
      if (g.talked) parts.push(`${g.talked} call${g.talked > 1 ? 's' : ''}, ${g.seconds < 60 ? 'under a minute' : `${Math.round(g.seconds / 60)} min`}`);
      if (g.missed) parts.push(`${g.missed} missed or unanswered`);
      out.push({ time: g.first.time, label: `Calls: ${person}`, aside: parts.join('; '), ref: g.first.ref, seenAs: [`- [${hhmm(g.first.time)}] **Calls:`] });
    }
    return out;
  },
};
