#!/usr/bin/env node
// Parse a Telegram Desktop export (JSON) into per-chat-per-day stubs in timeline/daily/.
//   _raw/telegram/result.json   (Settings → Advanced → Export Telegram data, "Machine-readable JSON")
//
// Days are filed by UTC like the
// other parsers; `node scripts/source-dump.js YYYY-MM --only=telegram` prints the messages in local time.
// Idempotent: a stub already in the file (even with a summary appended) isn't added again.

const fs = require('fs');
const path = require('path');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');
const { DATA } = require('./lib/paths');

// _raw/ is gitignored, so from a worktree look upward for it
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const RESULT = path.join(findRaw(), 'telegram', 'result.json');
const SRC = '_raw/telegram/result.json';
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

// Telegram's own notifications (login codes): not a conversation
const SERVICE = 777000;

// A chat's label in the daily files: the contact name the owner saved, or the group's title.
const chatLabel = (c) => `Telegram: ${c.name && c.name !== 'null' ? c.name : 'deleted account'}`;

function appendLines(filePath, dateStr, newLines) {
  newLines = newLines.map((l) => redactDeadnames(maskPII(l)));
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const toAdd = newLines.filter((l) => !existing.includes(l.split(' — *Source:')[0]));
  if (!toAdd.length) return 'skipped';
  // keep new events above any ## Notes section
  const at = existing.search(/\n## Notes\b/);
  const out = at < 0 ? existing.trimEnd() + '\n' + toAdd.join('\n') + '\n'
    : existing.slice(0, at).trimEnd() + '\n' + toAdd.join('\n') + '\n' + existing.slice(at);
  fs.writeFileSync(filePath, out);
  return 'updated';
}

function main() {
  const data = JSON.parse(fs.readFileSync(RESULT, 'utf8'));
  const byDate = {};
  let chats = 0, stubs = 0;
  for (const c of data.chats?.list || []) {
    if (c.id === SERVICE) continue;
    const counts = {};
    for (const m of c.messages || []) {
      if (m.type !== 'message' || !m.date_unixtime) continue;
      const d = new Date(Number(m.date_unixtime) * 1000).toISOString().slice(0, 10);
      counts[d] = (counts[d] || 0) + 1;
    }
    if (!Object.keys(counts).length) continue;
    chats++;
    for (const [d, n] of Object.entries(counts)) {
      (byDate[d] ||= []).push(`- **${chatLabel(c)}**: ${n} ${n === 1 ? 'message' : 'messages'} — *Source: ${SRC}*`);
      stubs++;
    }
  }
  const tally = { created: 0, updated: 0, skipped: 0 };
  for (const d of Object.keys(byDate).sort()) {
    for (let i = 0; ; i++) {
      try { tally[appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, byDate[d])]++; break; } catch (e) { if (i >= 4) throw e; } // Windows: transient UNKNOWN
    }
  }
  console.log(`${chats} chats, ${stubs} day-stubs over ${Object.keys(byDate).length} dates`);
  console.log(`Created: ${tally.created}, Updated: ${tally.updated}, Skipped: ${tally.skipped}`);
}

module.exports = { chatLabel };
if (require.main === module) main();
