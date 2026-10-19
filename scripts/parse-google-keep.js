#!/usr/bin/env node
// Parse Google Keep notes into daily timeline entries.
// Skips trashed notes. Long notes also written to memory/keep/.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const KEEP_DIR = path.join(RAW, 'google/extracted/Takeout/Keep');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const MEMORY_DIR = path.join(DATA, 'memory/keep');
const SRC_BASE = '_raw/google/extracted/Takeout/Keep';

function appendLines(filePath, dateStr, newLines) {
  if (!newLines.length) return 'noop';
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const toAdd = newLines.map(maskPII).filter(l => !existing.includes(l));
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

function usecToDate(usec) {
  const d = new Date(usec / 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

function truncate(text, max) {
  if (!text || text.length <= max) return text;
  return text.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

const notes = fs.readdirSync(KEEP_DIR).filter(f => f.endsWith('.json'));
let timeline = 0, memory = 0, trashed = 0;
const byDate = {};

for (const file of notes) {
  const note = JSON.parse(fs.readFileSync(path.join(KEEP_DIR, file), 'utf8'));
  if (note.isTrashed) { trashed++; continue; }

  const ts = note.createdTimestampUsec || note.userEditedTimestampUsec;
  if (!ts) continue;
  const date = usecToDate(ts);
  const src = `${SRC_BASE}/${file}`;

  // Get text content
  let text = '';
  if (note.textContent) {
    text = note.textContent.replace(/\s+/g, ' ').trim();
  } else if (note.listContent) {
    text = note.listContent.map(i => `${i.isChecked ? '☑' : '☐'} ${i.text}`).join('; ');
  }
  if (!text) continue;

  const title = note.title ? `"${note.title}" — ` : '';
  const preview = truncate(text, 200);
  const line = `- **Google Keep**: ${title}${preview} — *Source: ${src}*`;

  if (!byDate[date]) byDate[date] = [];
  byDate[date].push(line);
  timeline++;

  // Save long/substantive notes to memory/keep/
  if (text.length > 300) {
    fs.mkdirSync(MEMORY_DIR, { recursive: true });
    const slug = file.replace('.json', '');
    const outPath = path.join(MEMORY_DIR, `${slug}.md`);
    if (!fs.existsSync(outPath)) {
      const header = note.title ? `# ${note.title}\n\n` : `# Keep Note — ${date}\n\n`;
      fs.writeFileSync(outPath, `${header}*Created: ${date} | Source: ${src}*\n\n${note.textContent || text}\n`);
      memory++;
    }
  }
}

let created = 0, updated = 0, skipped = 0;
for (const [d, lines] of Object.entries(byDate).sort()) {
  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Notes: ${timeline} added, ${trashed} trashed (skipped), ${memory} saved to memory/keep/`);
console.log(`Dates: ${Object.keys(byDate).length}`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
