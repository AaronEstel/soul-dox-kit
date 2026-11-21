// Masks personal identifiers (emails, street and phone numbers, order numbers, one-time codes, etc.)
// across the archive's markdown: summaries, dossiers, and what the day files hold. Lines generated from the
// sources are masked as they are made (lib/plugins.js) and never pass through here. Run it after writing by hand,
// alongside redact-deadname.js.
// Usage: node scripts/redact-pii.js [--dry]
const fs = require('fs');
const path = require('path');
const { maskPII } = require('./lib/pii');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const DIRS = ['timeline', 'people', 'memory', 'meta'];
const dry = process.argv.includes('--dry');
let files = 0, lines = 0;
const samples = [];

// Windows sometimes reports a transient UNKNOWN error while another process has the file open.
function writeWithRetry(p, text, tries = 5) {
  for (let i = 1; ; i++) {
    try { return fs.writeFileSync(p, text); } catch (e) {
      if (i >= tries || e.code !== 'UNKNOWN') throw e;
      const until = Date.now() + 200 * i; while (Date.now() < until) { /* brief wait */ }
    }
  }
}

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith('.md')) continue;
    const before = fs.readFileSync(p, 'utf8').split('\n');
    let changed = 0;
    const after = before.map(l => {
      const m = maskPII(l);
      if (m !== l) { changed++; if (samples.length < 60) samples.push([path.relative(ROOT, p), l, m]); }
      return m;
    });
    if (!changed) continue;
    files++; lines += changed;
    if (!dry) writeWithRetry(p, after.join('\n'));
  }
}
for (const d of DIRS) walk(path.join(ROOT, d));
if (dry) for (const [f, a, b] of samples) {
  // show only the changed span, roughly
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  console.log(`${f}\n   - ${a.slice(Math.max(0, i - 40), i + 60)}\n   + ${b.slice(Math.max(0, i - 40), i + 60)}`);
}
console.log(`${dry ? '[dry] would change' : 'changed'} ${lines} lines in ${files} files`);
