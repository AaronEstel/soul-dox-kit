#!/usr/bin/env node
// Per-thread-per-day stubs in timeline/daily/ for Messenger's end-to-end encrypted chats
// (_raw/facebook-e2ee/extracted/, see scripts/lib/messenger-e2ee.js). Same "**Messenger: Name**"
// label as parse-facebook-messages.js; days are UTC. Full text: source-dump.js --only=messenger.
// Idempotent: a stub already in the file (even with a summary appended) isn't added again.

const fs = require('fs');
const path = require('path');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');
const { loadE2ee } = require('./lib/messenger-e2ee');
const { DATA } = require('./lib/paths');

function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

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
  const byDate = {};
  let threads = 0, stubs = 0;
  for (const t of loadE2ee(findRaw())) {
    const counts = {};
    for (const m of t.messages) {
      const d = new Date(m.ms).toISOString().slice(0, 10);
      counts[d] = (counts[d] || 0) + 1;
    }
    if (!Object.keys(counts).length) continue;
    threads++;
    for (const [d, n] of Object.entries(counts)) {
      (byDate[d] ||= []).push(`- **Messenger: ${t.title}**: ${n} ${n === 1 ? 'message' : 'messages'} — *Source: _raw/facebook-e2ee/extracted/${t.file}*`);
      stubs++;
    }
  }
  const tally = { created: 0, updated: 0, skipped: 0 };
  for (const d of Object.keys(byDate).sort()) {
    for (let i = 0; ; i++) {
      try { tally[appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, byDate[d])]++; break; } catch (e) { if (i >= 4) throw e; } // Windows: transient UNKNOWN
    }
  }
  console.log(`${threads} threads, ${stubs} day-stubs over ${Object.keys(byDate).length} dates`);
  console.log(`Created: ${tally.created}, Updated: ${tally.updated}, Skipped: ${tally.skipped}`);
}

main();
