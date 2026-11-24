// Snapchat's data download (accounts.snapchat.com → My Data, with JSON files), unzipped into _raw/snapchat/extracted/.
// Snapchat keeps little: who snaps and chats were with and when (a chat's words only where it was saved), friends
// with the day each was added, saved memories, and the account's creation. From json/:
//   snap_history.json, chat_history.json   per friend: each snap or chat with its time and direction
//   friends.json                           friends, with the day added
//   memories_history.json                  saved memories
//   account.json                           the account's creation
// Timeline: one "Snapchat: Name" line per person per day (snaps and chats, each way), and a "Snapchat" line for
// friends added, memories saved and the account's creation. People show under the display name in the friends
// list (or meta/aliases.json, platform Snapchat); usernames are never written. Left unread: searches, story
// views, locations, sign-ins and ad interests; the files in chat_media/ and memories/ (the export doesn't say
// which message each belongs to).

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'snapchat', 'extracted', 'json');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const utc = (s) => { const m = (s || '').match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null; };
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');
const n = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

module.exports = {
  id: 'snapchat',
  name: 'Snapchat',
  describe: 'accounts.snapchat.com → My Data (include JSON files); unzip into _raw/snapchat/extracted/',
  folder: 'snapchat/extracted',
  detect: (ctx) => fs.existsSync(path.join(dir(ctx), 'account.json')) || fs.existsSync(path.join(dir(ctx), 'snap_history.json')),
  dedupe: 'label',
  dump: { chat: 'thread' },

  *read(ctx) {
    const file = (name) => path.join(dir(ctx), name);
    const ref = (name) => ({ file: ctx.rel(file(name)) });
    const friends = readJson(file('friends.json')) || {};
    const shown = new Map();
    for (const group of Object.values(friends)) for (const f of Array.isArray(group) ? group : []) if (f.Username && f['Display Name'] && !shown.has(f.Username)) shown.set(f.Username, f['Display Name']);
    const who = (username) => ctx.aliases.name('Snapchat', username) || shown.get(username) || (username === 'teamsnapchat' ? 'Team Snapchat' : 'a Snapchat friend');

    for (const [kind, name] of [['snap', 'snap_history.json'], ['chat', 'chat_history.json']]) {
      for (const [username, rows] of Object.entries(readJson(file(name)) || {})) {
        if (!Array.isArray(rows)) continue;
        const person = who(username);
        for (const r of rows) {
          const time = utc(r.Created);
          if (!time) continue;
          const type = (r['Media Type'] || '').toLowerCase();
          yield {
            id: `${kind}:${r['Created(microseconds)'] || time}:${r.IsSender ? 'out' : 'in'}`, kind, time,
            thread: `Snapchat: ${r['Conversation Title'] || person}`, author: r.IsSender ? ctx.config.owner.name : person,
            text: r.Content || (kind === 'snap' ? `[snap${type ? `: ${type}` : ''}]` : `[${type && type !== 'text' ? type : 'chat, not saved'}]`),
            data: { person: r['Conversation Title'] || person, sent: Boolean(r.IsSender) }, ref: ref(name),
          };
        }
      }
    }
    for (const f of friends.Friends || []) {
      const time = utc(f['Creation Timestamp']);
      if (time && f.Username) yield { id: `friend:${time}:${who(f.Username)}`, kind: 'friend', time, people: [who(f.Username)], text: '', data: { what: `became friends with ${who(f.Username)}` }, ref: ref('friends.json') };
    }
    for (const m of (readJson(file('memories_history.json')) || {})['Saved Media'] || []) {
      const time = utc(m.Date);
      if (time) yield { id: `memory:${time}`, kind: 'memory', time, text: '', data: { type: (m['Media Type'] || 'memory').toLowerCase() }, ref: ref('memories_history.json') };
    }
    const made = utc((((readJson(file('account.json')) || {})['Basic Information']) || {})['Creation Date']);
    if (made) yield { id: 'account', kind: 'account', time: made, text: '', data: { what: 'account created' }, ref: ref('account.json') };
  },

  lines(records) {
    const out = [];
    const people = new Map();
    for (const r of records.filter((r) => r.kind === 'snap' || r.kind === 'chat')) (people.get(r.data.person) || people.set(r.data.person, []).get(r.data.person)).push(r);
    for (const [person, rs] of people) {
      const count = (kind, sent) => rs.filter((r) => r.kind === kind && r.data.sent === sent).length;
      const parts = [
        ...(count('snap', false) ? [`${n(count('snap', false), 'snap')} received`] : []), ...(count('snap', true) ? [`${n(count('snap', true), 'snap')} sent`] : []),
        ...(count('chat', false) + count('chat', true) ? [`${n(count('chat', false) + count('chat', true), 'chat')}${count('chat', true) ? ` (${count('chat', true)} sent)` : ''}`] : []),
      ];
      out.push({ label: `Snapchat: ${person}`, text: parts.join(', '), ref: { file: rs[0].ref.file } });
    }
    const other = records.filter((r) => r.kind === 'friend' || r.kind === 'account').sort((a, b) => a.time - b.time);
    const saved = records.filter((r) => r.kind === 'memory');
    const parts = [...other.map((r) => r.data.what), ...(saved.length ? [`saved ${n(saved.length, 'memory', 'memories')}`] : [])];
    if (parts.length) out.push({ label: 'Snapchat', text: parts.join(' · '), ref: { file: (other[0] || saved[0]).ref.file } });
    return out;
  },
};
