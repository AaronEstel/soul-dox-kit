// Name the other side of a Twitter DM conversation.
//
// The DM export identifies people only by numeric user id. The owner's own tweets pair
// ids with screen names (in_reply_to_* and @mentions), so the most recent screen name
// seen for an id gives its @handle, and meta/aliases.json maps the handle to a person.
// Callers print the name or handle, never the id (account ids stay out of the archive).

const fs = require('fs');
const path = require('path');
const { DATA } = require('./paths');

const loadJS = (f) => { const s = fs.readFileSync(f, 'utf8'); return JSON.parse(s.slice(s.indexOf('['))); };

function aliasNames(aliasesFile) {
  const byHandle = {};
  let aliases = {};
  try { aliases = JSON.parse(fs.readFileSync(aliasesFile, 'utf8')); } catch {}
  for (const e of Object.values(aliases)) {
    for (const a of e.aliases || []) {
      if (/twitter/i.test(a.platform || '') && a.name) byHandle[a.name.replace(/^@/, '').toLowerCase()] = e.canonical;
    }
  }
  return byHandle;
}

// dataDir: an archive's data/ folder. Returns { accountId, handleOf(id), labelOf(conversationId) }.
function twitterNames(dataDir, aliasesFile = path.join(DATA, 'meta/aliases.json')) {
  const acct = loadJS(path.join(dataDir, 'account.js'))[0]?.account || {};
  const seen = {}; // id -> { name, at }
  const note = (id, name, at) => { if (id && name && (!seen[id] || at > seen[id].at)) seen[id] = { name, at }; };
  for (const f of fs.readdirSync(dataDir).filter((f) => /^tweets(-part\d+)?\.js$/.test(f))) {
    for (const { tweet: t } of loadJS(path.join(dataDir, f))) {
      const at = Date.parse(t.created_at) || 0;
      note(t.in_reply_to_user_id_str, t.in_reply_to_screen_name, at);
      for (const m of t.entities?.user_mentions || []) note(m.id_str, m.screen_name, at);
    }
  }
  const byHandle = aliasNames(aliasesFile);
  const handleOf = (id) => (seen[id] ? '@' + seen[id].name : null);
  const nameOf = (id) => (seen[id] && byHandle[seen[id].name.toLowerCase()]) || handleOf(id);
  const labelOf = (conversationId) => {
    const parts = String(conversationId).split('-');
    if (parts.length !== 2) return 'a group chat';
    const other = parts.find((p) => p !== acct.accountId) || parts[0];
    return nameOf(other) || 'an unknown account';
  };
  return { accountId: acct.accountId, handleOf, nameOf, labelOf };
}

module.exports = { twitterNames, aliasNames };
