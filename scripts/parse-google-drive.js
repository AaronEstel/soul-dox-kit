#!/usr/bin/env node
// Parse Google Drive export into daily timeline entries.
// Uses filesystem mtime (preserved by Takeout as last-modified date in Drive).
// Covers document types only; images/video should go to Immich separately.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const DRIVE_DIR = path.join(RAW, 'google/extracted/Takeout/Drive');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_BASE = '_raw/google/extracted/Takeout/Drive';

// Document types worth tracking in the timeline
const DOC_EXTS = new Set(['.docx', '.doc', '.pdf', '.txt', '.md', '.xlsx', '.xls', '.csv', '.pptx', '.ppt', '.epub']);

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

// Walk Drive directory collecting document files
const byDate = {}; // date → [{ name, relPath }]
let total = 0;

function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const fullPath = path.join(dir, f);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      walk(fullPath);
      continue;
    }
    const ext = path.extname(f).toLowerCase();
    if (!DOC_EXTS.has(ext)) continue;

    const date = stat.mtime.toISOString().slice(0, 10);
    const relPath = fullPath.slice(DRIVE_DIR.length + 1).replace(/\\/g, '/');

    if (!byDate[date]) byDate[date] = [];
    byDate[date].push({ name: f, relPath });
    total++;
  }
}

walk(DRIVE_DIR);
console.log(`Documents: ${total} across ${Object.keys(byDate).length} dates`);

let created = 0, updated = 0, skipped = 0;

for (const [date, files] of Object.entries(byDate).sort()) {
  const show = files.slice(0, 5).map(f => `"${f.name}"`).join(', ');
  const more = files.length > 5 ? ` (+${files.length - 5} more)` : '';
  // Source points to the first file's folder for easy navigation
  const folder = files[0].relPath.includes('/') ? files[0].relPath.slice(0, files[0].relPath.lastIndexOf('/')) : '';
  const src = folder ? `${SRC_BASE}/${folder}/` : `${SRC_BASE}/`;
  const line = `- **Google Drive**: ${files.length} doc${files.length > 1 ? 's' : ''} modified — ${show}${more} — *Source: ${src}*`;

  const result = appendLines(path.join(TIMELINE_DIR, `${date}.md`), date, [line]);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
