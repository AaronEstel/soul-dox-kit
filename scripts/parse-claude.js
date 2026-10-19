#!/usr/bin/env node
// Parse Claude conversation export into daily timeline entries.
// Skips months already ingested manually (before CUTOFF_DATE).
// Uses the summary field when available; falls back to first human message.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const config = require('./lib/config');
const { DATA } = require('./lib/paths');

// _raw/ is gitignored, so from a worktree look upward for it
const CLAUDE_DIR = (() => {
  let dir = DATA;
  for (let i = 0; i < 6 && !fs.existsSync(path.join(dir, '_raw')); i++) dir = path.dirname(dir);
  return path.join(dir, '_raw/llm-chats/Claude/extracted');
})();
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

// Conversations before this date are skipped, for months already ingested by hand (config.claude.skipBefore)
const CUTOFF_DATE = new Date(config.claude.skipBefore || 0);

function appendLines(filePath, dateStr, newLines) {
  newLines = newLines.map(maskPII);
  if (!newLines.length) return 'noop';
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  // Deduplicate by UUID: skip if the conversation UUID is already anywhere in the file
  const toAdd = newLines.filter(l => {
    const uuidMatch = l.match(/`([0-9a-f-]{36})`/);
    if (uuidMatch && existing.includes(uuidMatch[1])) return false;
    return !existing.includes(l);
  });
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

function isoToDate(isoStr) {
  return isoStr.slice(0, 10);
}

function firstSentence(text, max = 280) {
  if (!text) return '';
  // Strip markdown bold headers like "**Conversation Overview**\n\n"
  text = text.replace(/^\*\*[^*]+\*\*\s*\n+/, '').trim();
  // Take up to first sentence break within max chars
  const chunk = text.slice(0, max);
  const sentenceEnd = chunk.search(/[.!?]\s/);
  if (sentenceEnd > 40) return chunk.slice(0, sentenceEnd + 1).trim();
  return chunk.replace(/\s+\S*$/, '').trim() + (text.length > max ? '…' : '');
}

function buildEntry(convo) {
  const title = (convo.name || 'Untitled').replace(/\n/g, ' ').trim();
  const uuid = convo.uuid;
  const src = `Claude/conversations.json \`${uuid}\``;

  let snippet = '';
  if (convo.summary) {
    snippet = firstSentence(convo.summary);
  } else {
    const firstMsg = (convo.chat_messages || []).find(m => m.sender === 'human');
    if (firstMsg && firstMsg.text) {
      snippet = firstSentence(firstMsg.text);
    }
  }

  const body = snippet ? `"${title}" — ${snippet}` : `"${title}"`;
  return `- **Claude**: ${body} — *Source: ${src}*`;
}

async function main() {
  const convos = JSON.parse(
    fs.readFileSync(path.join(CLAUDE_DIR, 'conversations.json'), 'utf8')
  );

  const byDate = {};
  let skippedOld = 0;

  for (const convo of convos) {
    if (!convo.created_at) continue;
    const created = new Date(convo.created_at);
    if (created < CUTOFF_DATE) { skippedOld++; continue; }

    const d = isoToDate(convo.created_at);
    if (!byDate[d]) byDate[d] = [];
    byDate[d].push(buildEntry(convo));
  }

  let created = 0, updated = 0, skipped = 0;
  for (const [d, lines] of Object.entries(byDate).sort()) {
    const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
  }

  console.log(`Skipped (already ingested): ${skippedOld}`);
  console.log(`Dates: ${Object.keys(byDate).length}`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
  console.log(`Total entries: ${Object.values(byDate).flat().length}`);
}

main().catch(console.error);
