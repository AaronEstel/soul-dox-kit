// Inserts lines into timeline/daily/YYYY-MM-DD.md under "## Events", skipping any line whose bold label
// (the first **...** span) is already in that day's file, so a rerun or a summary added after the label
// doesn't duplicate it. Used by the old-phone parsers.

const fs = require('fs');
const path = require('path');
const { DATA, RAW } = require('./paths');

const DAILY = path.join(DATA, 'timeline/daily');
const labelOf = l => (l.match(/\*\*[^*]+\*\*/) || [l])[0];

function insertDaily(byDay, { dry = false } = {}) {
  let created = 0, updated = 0, added = 0;
  for (const [d, entries] of Object.entries(byDay).sort()) {
    const file = path.join(DAILY, `${d}.md`);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const seen = new Set();
    const fresh = entries.sort((a, b) => a.ms - b.ms).map(e => e.line)
      .filter(l => { const k = labelOf(l); if (existing.includes(k) || seen.has(k)) return false; seen.add(k); return true; });
    if (!fresh.length) continue;
    if (!existing) {
      if (!dry) fs.writeFileSync(file, `# ${d}\n\n## Events\n${fresh.join('\n')}\n`);
      created++; added += fresh.length;
      continue;
    }
    const L = existing.split('\n');
    let i = L.findIndex(l => /^## Events/.test(l));
    if (i < 0) { L.splice(1, 0, '', '## Events'); i = 2; }
    let j = i + 1;
    while (j < L.length && !/^## /.test(L[j])) j++;
    while (j > i + 1 && L[j - 1].trim() === '') j--;
    L.splice(j, 0, ...fresh);
    if (!dry) fs.writeFileSync(file, L.join('\n'));
    updated++; added += fresh.length;
  }
  return { created, updated, added };
}

// The exports folder, from lib/paths.js (it also finds a worktree's shared _raw/).
function findRaw() {
  return RAW;
}

module.exports = { insertDaily, findRaw };
