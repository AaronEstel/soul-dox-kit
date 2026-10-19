#!/usr/bin/env node
// Parse OpenAI/ChatGPT conversation export into daily timeline stubs.
// One entry per conversation per day it was created; content deferred to monthly ingest.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const OPENAI_DIR = path.join(RAW, 'llm-chats/OpenAI/extracted');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

function getDateStr(timestamp) {
  const d = new Date(timestamp * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

function appendLines(filePath, dateStr, newLines) {
  newLines = newLines.map(maskPII);
  if (!newLines.length) return 'noop';
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const toAdd = newLines.filter(l => {
    // Deduplicate by convo ID if present
    const idMatch = l.match(/`([0-9a-f-]{36})`/);
    if (idMatch && existing.includes(idMatch[1])) return false;
    return !existing.includes(l);
  });
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

function getDallePrompts(mapping) {
  const prompts = [];
  for (const m of Object.values(mapping)) {
    for (const p of m.message?.content?.parts || []) {
      // Old format: image_asset_pointer with metadata.dalle.prompt
      if (typeof p === 'object' && p.metadata?.dalle?.prompt) {
        prompts.push(p.metadata.dalle.prompt);
      }
      // New format: JSON string with prompt key in assistant/tool message
      if (typeof p === 'string' && p.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(p);
          if (parsed.prompt) prompts.push(parsed.prompt);
        } catch {}
      }
    }
  }
  return prompts;
}

function truncate(text, max = 80) {
  if (!text || text.length <= max) return text;
  return text.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

const byDate = {};
const convoFiles = fs.readdirSync(OPENAI_DIR).filter(f => f.startsWith('conversations-'));

for (const file of convoFiles.sort()) {
  const convos = JSON.parse(fs.readFileSync(path.join(OPENAI_DIR, file), 'utf8'));
  const src = `_raw/llm-chats/OpenAI/extracted/${file}`;

  for (const convo of convos) {
    if (!convo.create_time) continue;
    const d = getDateStr(convo.create_time);
    const title = (convo.title || 'Untitled').replace(/\n/g, ' ').trim();
    const model = convo.default_model_slug || '';
    const modelNote = model ? ` [${model}]` : '';
    const dallePrompts = getDallePrompts(convo.mapping || {});
    const dalleNote = dallePrompts.length
      ? ` — generated ${dallePrompts.length} image(s): "${dallePrompts.slice(0, 2).map(p => truncate(p)).join('", "')}"`
      : '';
    const idNote = convo.id ? ` \`${convo.id}\`` : '';
    const line = `- **ChatGPT**${modelNote}: "${title}"${dalleNote} — *Source: ${src}${idNote}*`;
    if (!byDate[d]) byDate[d] = [];
    byDate[d].push(line);
  }
}

let created = 0, updated = 0, skipped = 0;
for (const [d, lines] of Object.entries(byDate).sort()) {
  const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, [...new Set(lines)]);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else if (result === 'skipped') skipped++;
}

console.log(`Done. Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
console.log(`Total dates: ${Object.keys(byDate).length}, Total conversations: ${Object.values(byDate).flat().length}`);
