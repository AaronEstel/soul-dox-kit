#!/usr/bin/env node
// Parse Grok conversation data from Twitter/X export.
// One timeline entry per chat conversation, keyed by chatId for deduplication.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const TWITTER_DIR = path.join(RAW, 'twitter');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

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
    const idMatch = l.match(/`(\d{15,20})`/);
    if (idMatch && existing.includes(idMatch[1])) return false;
    return !existing.includes(l);
  });
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

function loadJS(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw.replace(/^window\.[^\s]+ = /, ''));
}

function isoToDate(iso) {
  return iso.slice(0, 10);
}

function truncate(text, max = 200) {
  if (!text || text.length <= max) return text;
  return text.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

async function main() {
  const byDate = {};
  let totalChats = 0;

  for (const dir of fs.readdirSync(TWITTER_DIR)) {
    const grokFile = path.join(TWITTER_DIR, dir, 'data', 'grok-chat-item.js');
    if (!fs.existsSync(grokFile)) continue;

    const items = loadJS(grokFile);
    const src = `_raw/twitter/${dir}/data/grok-chat-item.js`;

    // Group messages by chatId, preserving insertion order (items are chronological)
    const chats = new Map();
    for (const entry of items) {
      const g = entry.grokChatItem;
      if (!g.chatId || !g.createdAt) continue;
      if (!chats.has(g.chatId)) {
        chats.set(g.chatId, { firstDate: g.createdAt, firstUserMsg: null, mode: g.grokMode?.name || '', generatedImages: [] });
      }
      const chat = chats.get(g.chatId);
      if (!chat.firstUserMsg && g.sender?.name === 'User') {
        chat.firstUserMsg = g.message;
      }
      // Collect generated image prompts from Agent messages
      if (g.sender?.name === 'Agent' && g.attachments?.length && g.message?.includes('generated an image')) {
        const promptMatch = g.message.match(/prompt:\s*'([^']+)'/);
        if (promptMatch) chat.generatedImages.push(promptMatch[1]);
      }
    }

    for (const [chatId, chat] of chats) {
      const d = isoToDate(chat.firstDate);
      const topic = truncate(chat.firstUserMsg || 'Untitled');
      const modeNote = chat.mode && chat.mode !== 'Regular' ? ` [${chat.mode} mode]` : '';
      const imgNote = chat.generatedImages.length
        ? ` — generated ${chat.generatedImages.length} image(s): "${chat.generatedImages.slice(0,2).map(p => truncate(p, 60)).join('", "')}${chat.generatedImages.length > 2 ? '…' : '"'}`
        : '';
      const line = `- **Grok**${modeNote}: "${topic}"${imgNote} — *Source: ${src} \`${chatId}\`*`;
      if (!byDate[d]) byDate[d] = [];
      byDate[d].push(line);
      totalChats++;
    }
  }

  let created = 0, updated = 0, skipped = 0;
  for (const [d, lines] of Object.entries(byDate).sort()) {
    const result = appendLines(path.join(TIMELINE_DIR, `${d}.md`), d, lines);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
  }

  console.log(`Chats: ${totalChats}`);
  console.log(`Dates: ${Object.keys(byDate).length}`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

main().catch(console.error);
