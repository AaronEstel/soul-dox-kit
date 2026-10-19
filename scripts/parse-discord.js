#!/usr/bin/env node
// Parse Discord message export into daily timeline entries.
// One entry per channel per day; DMs use participant name from index.json.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const DISCORD_DIR = path.join(RAW, 'discord/extracted/Messages');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

function appendLines(filePath, dateStr, newLines) {
  if (!newLines.length) return 'noop';
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  // Match on the text before the source marker so stubs enriched with a summary still dedupe.
  const toAdd = newLines.map(maskPII).filter(l => !existing.includes(l.split(' — *Source:')[0]));
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

function msgDate(timestamp) {
  // "2022-10-12 21:02:57" → "2022-10-12"
  return timestamp.slice(0, 10);
}

// Load alias map: { handle → canonical display name }
const ALIASES_PATH = path.join(DATA, 'meta/aliases.json');
const aliasData = JSON.parse(fs.readFileSync(ALIASES_PATH, 'utf8'));
const KNOWN_USERS = {};
for (const person of Object.values(aliasData)) {
  for (const a of person.aliases || []) {
    if (a.platform === 'Discord') KNOWN_USERS[a.name] = person.canonical;
  }
}

function cleanIndexName(raw) {
  if (!raw || raw === 'None' || raw === 'Unknown channel') return null;
  // "Direct Message with username#0" → "username"
  const dmMatch = raw.match(/^Direct Message with (.+?)(?:#\d+)?$/);
  if (dmMatch) {
    const handle = dmMatch[1];
    return KNOWN_USERS[handle] || handle;
  }
  // "channel in Server" → keep as-is
  return raw;
}

async function main() {
  const indexPath = path.join(DISCORD_DIR, 'index.json');
  const channelIndex = JSON.parse(fs.readFileSync(indexPath, 'utf8'));

  const channelDirs = fs.readdirSync(DISCORD_DIR)
    .filter(f => f.startsWith('c') && f !== 'index.json')
    .map(f => ({ folder: f, id: f.slice(1) }));

  // byDate[YYYY-MM-DD] = [lines]
  const byDate = {};
  function addLine(date, line) {
    if (!byDate[date]) byDate[date] = [];
    byDate[date].push(line);
  }

  let channelsProcessed = 0;
  let totalMessages = 0;

  for (const { folder, id } of channelDirs) {
    const chPath = path.join(DISCORD_DIR, folder);
    const chInfo = JSON.parse(fs.readFileSync(path.join(chPath, 'channel.json'), 'utf8'));
    const messages = JSON.parse(fs.readFileSync(path.join(chPath, 'messages.json'), 'utf8'));

    if (!messages.length) continue;

    const isDM = chInfo.type === 'DM' || chInfo.type === 'GROUP_DM';
    const indexLabel = cleanIndexName(channelIndex[id]);
    const src = `_raw/discord/extracted/Messages/${folder}/messages.json`;

    // Build display label
    let label;
    if (isDM) {
      label = indexLabel ? `Discord DM (${indexLabel})` : 'Discord DM (unknown)';
    } else {
      const channel = chInfo.name || 'unknown';
      const guild = chInfo.guild ? chInfo.guild.name : 'unknown server';
      label = `Discord (#${channel} in ${guild})`;
    }

    // Group by date
    const perDay = {};
    for (const msg of messages) {
      if (!msg.Timestamp) continue;
      const d = msgDate(msg.Timestamp);
      if (!perDay[d]) perDay[d] = 0;
      perDay[d]++;
    }

    for (const [date, count] of Object.entries(perDay)) {
      const noun = count === 1 ? 'message' : 'messages';
      addLine(date, `- **${label}**: ${count} ${noun} — *Source: ${src}*`);
    }

    channelsProcessed++;
    totalMessages += messages.length;
  }

  let created = 0, updated = 0, skipped = 0;
  for (const [date, lines] of Object.entries(byDate).sort()) {
    const result = appendLines(path.join(TIMELINE_DIR, `${date}.md`), date, [...new Set(lines)]);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skipped++;
  }

  console.log(`Channels: ${channelsProcessed}, Messages: ${totalMessages}`);
  console.log(`Dates: ${Object.keys(byDate).length}`);
  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
}

main().catch(console.error);
