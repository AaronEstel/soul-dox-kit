#!/usr/bin/env node
// Parse Roam Research daily notes export into timeline entries.
// Date-named files (e.g. "April 14th, 2021.md") → YYYY-MM-DD timeline entries.
// Topic pages are skipped and listed at the end.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const ROAM_DIR = path.join(RAW, 'Roam Research/extracted');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

const MONTHS = {
  January: '01', February: '02', March: '03', April: '04',
  May: '05', June: '06', July: '07', August: '08',
  September: '09', October: '10', November: '11', December: '12',
};

function parseDateFromFilename(filename) {
  const base = path.basename(filename, '.md');
  const m = base.match(/^(\w+)\s+(\d+)(?:st|nd|rd|th),\s+(\d{4})$/);
  if (!m) return null;
  const monthNum = MONTHS[m[1]];
  if (!monthNum) return null;
  return `${m[3]}-${monthNum}-${String(parseInt(m[2])).padStart(2, '0')}`;
}

// Parse Roam's nested bullet format into a tree: [{text, children}]
function parseBlocks(content) {
  const lines = content.split('\n');
  const root = [];
  const stack = [{ depth: -1, children: root }];

  for (const raw of lines) {
    if (!raw.trim()) continue;
    const m = raw.match(/^( *)- ([\s\S]*)$/);
    if (!m) continue;
    const depth = m[1].length;
    const text = m[2].trim();
    const node = { text, children: [] };

    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
    stack[stack.length - 1].children.push(node);
    stack.push({ depth, children: node.children, node });
  }
  return root;
}

function stripLinks(text) {
  // [[PageName]] → PageName; [text](url) → text
  return text
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}

function truncate(text, max = 220) {
  return text.length > max ? text.slice(0, max).replace(/\s+\S*$/, '') + '…' : text;
}

// Convert top-level blocks to timeline entry lines.
function blocksToLines(blocks, sourceFilename) {
  const src = `Roam Research/extracted/${sourceFilename}`;
  const lines = [];

  for (const block of blocks) {
    const sectionMatch = block.text.match(/^\[\[([^\]]+)\]\]$/);

    if (sectionMatch) {
      const section = sectionMatch[1];
      if (block.children.length === 0) continue;
      const items = block.children
        .map(c => stripLinks(c.text))
        .filter(Boolean);
      if (!items.length) continue;
      const content = truncate(items.join('; '));
      lines.push(`- **Roam (${section})**: ${content} — *Source: ${src}*`);
    } else {
      // Free-form journal block — include top-level text + first child for context
      const topText = stripLinks(block.text);
      if (!topText) continue;
      let entry = topText;
      if (block.children.length > 0) {
        const firstChild = stripLinks(block.children[0].text);
        if (firstChild) entry += ` — ${firstChild}`;
      }
      lines.push(`- **Roam note**: ${truncate(entry)} — *Source: ${src}*`);
    }
  }

  return lines;
}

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

async function main() {
  const files = fs.readdirSync(ROAM_DIR)
    .filter(f => f.endsWith('.md'))
    .sort();

  let created = 0, updated = 0, skipped = 0;
  let totalEntries = 0;
  const topicPages = [];

  for (const filename of files) {
    const date = parseDateFromFilename(filename);
    if (!date) {
      topicPages.push(filename);
      continue;
    }

    const content = fs.readFileSync(path.join(ROAM_DIR, filename), 'utf8');
    if (!content.trim()) { skipped++; continue; }

    const blocks = parseBlocks(content);
    const lines = blocksToLines(blocks, filename);
    if (!lines.length) { skipped++; continue; }

    const outPath = path.join(TIMELINE_DIR, `${date}.md`);
    const result = appendLines(outPath, date, lines);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
    if (result !== 'noop') totalEntries += lines.length;
  }

  const dateFiles = files.length - topicPages.length;
  console.log(`Date files: ${dateFiles}, Topic pages: ${topicPages.length}`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
  console.log(`Total entries added: ${totalEntries}`);

  if (topicPages.length) {
    console.log('\nTopic pages (skipped — review for memory docs):');
    topicPages.forEach(f => console.log(`  ${f}`));
  }
}

main().catch(console.error);
