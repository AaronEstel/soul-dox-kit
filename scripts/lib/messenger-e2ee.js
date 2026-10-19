// Read Messenger's end-to-end encrypted chats, downloaded from secure storage (messenger.com →
// Privacy & safety → End-to-end encrypted chats → Message storage → Download secure storage data)
// and unzipped into _raw/facebook-e2ee/extracted/: one "<Name>_<n>.json" per thread plus media/.
// The regular Facebook download stops each of these threads when it switched to encryption.

const fs = require('fs');
const path = require('path');
const config = require('./config');
const { voiceTag, videoTag } = require('./voice');

const SELF = config.owner.displayNames[0];

function messageText(m, dir) {
  if (m.isUnsent) return '[unsent]';
  const media = (m.media || []).map((x) => {
    const ext = (x.uri || '').split('.').pop().toLowerCase();
    return ext === 'gif' ? '[gif]' : /^(mp4|mov|webm)$/.test(ext) ? videoTag(dir && x.uri && path.join(dir, x.uri)) : /^(m4a|mp3|aac|ogg|wav)$/.test(ext) ? voiceTag(dir && x.uri && path.join(dir, x.uri)) : '[photo]';
  });
  const reacts = (m.reactions || []).map((r) => `${r.reaction} ${r.actor === SELF ? config.owner.name : r.actor.split(' ')[0]}`);
  return [...media, m.text || '', reacts.length ? `(${reacts.join(', ')})` : ''].filter(Boolean).join(' ');
}

// [{ title, file, participants, messages: [{ ms, from, text }] }], cached by the folder's listing.
let memo = { key: '', threads: [] };
function loadE2ee(rawDir) {
  const dir = path.join(rawDir, 'facebook-e2ee', 'extracted');
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const key = files.map((f) => `${f}:${fs.statSync(path.join(dir, f)).size}`).join('|');
  if (memo.key === key) return memo.threads;
  const threads = [];
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const others = (j.participants || []).filter((p) => p !== SELF);
    threads.push({
      title: others.join(', ') || (j.threadName || f).replace(/_\d+(\.json)?$/, ''),
      file: f,
      participants: j.participants || [],
      messages: (j.messages || []).map((m) => ({ ms: m.timestamp, from: m.senderName, text: messageText(m, dir) })),
    });
  }
  memo = { key, threads };
  return threads;
}

module.exports = { loadE2ee, messageText };
