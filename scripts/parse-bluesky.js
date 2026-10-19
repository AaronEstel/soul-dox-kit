#!/usr/bin/env node
// Parse Bluesky repo.car export into daily timeline entries.
// Posts: full text. Reposts: URI stub. Likes: daily aggregate count. Follows: DID (resolve later).

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const CAR_FILE = path.join(RAW, 'bluesky/repo.car');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = '_raw/bluesky/repo.car';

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
  const { CarBlockIterator } = await import('@ipld/car');
  const { decode } = require('cbor-x');

  const bytes = fs.readFileSync(CAR_FILE);
  const iter = await CarBlockIterator.fromBytes(bytes);

  // Accumulate by date
  const posts = {};    // dateStr -> [line, ...]
  const reposts = {};  // dateStr -> [line, ...]
  const follows = {};  // dateStr -> [line, ...]
  const likeCounts = {}; // dateStr -> count

  for await (const block of iter) {
    try {
      const rec = decode(block.bytes);
      const type = rec['$type'];
      if (!type || !rec.createdAt) continue;
      const d = rec.createdAt.slice(0, 10);

      switch (type) {
        case 'app.bsky.feed.post': {
          const isReply = !!rec.reply;
          const label = isReply ? 'Bluesky Reply' : 'Bluesky Post';
          const text = (rec.text || '').replace(/\n+/g, ' ');
          const snippet = text.length > 300 ? text.slice(0, 300) + '…' : text;
          const line = snippet
            ? `- **${label}**: ${snippet} — *Source: ${SRC}*`
            : `- **${label}** — *Source: ${SRC}*`;
          if (!posts[d]) posts[d] = [];
          posts[d].push(line);
          break;
        }
        case 'app.bsky.feed.repost': {
          const uri = rec.subject?.uri || '';
          const line = `- **Bluesky Repost**: ${uri} — *Source: ${SRC}*`;
          if (!reposts[d]) reposts[d] = [];
          reposts[d].push(line);
          break;
        }
        case 'app.bsky.feed.like': {
          likeCounts[d] = (likeCounts[d] || 0) + 1;
          break;
        }
        case 'app.bsky.graph.follow': {
          const did = rec.subject || '';
          const line = `- **Bluesky Follow** (DID: ${did}) — *Source: ${SRC}*`;
          if (!follows[d]) follows[d] = [];
          follows[d].push(line);
          break;
        }
      }
    } catch (e) { /* skip non-record MST nodes */ }
  }

  // Merge all per-date lines: posts + reposts + likes aggregate + follows
  const byDate = {};
  const allDates = new Set([
    ...Object.keys(posts),
    ...Object.keys(reposts),
    ...Object.keys(likeCounts),
    ...Object.keys(follows),
  ]);
  for (const d of allDates) {
    byDate[d] = [
      ...(posts[d] || []),
      ...(reposts[d] || []),
      ...(follows[d] || []),
    ];
    if (likeCounts[d]) {
      byDate[d].push(`- **Bluesky Likes**: ${likeCounts[d]} posts liked — *Source: ${SRC}*`);
    }
  }

  let created = 0, updated = 0, skipped = 0;
  for (const [dateStr, lines] of Object.entries(byDate).sort()) {
    const result = appendLines(path.join(TIMELINE_DIR, `${dateStr}.md`), dateStr, [...new Set(lines)]);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else if (result === 'skipped') skipped++;
  }

  console.log(`Done. Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
  console.log(`Total dates: ${Object.keys(byDate).length}`);
  console.log(`Posts: ${Object.values(posts).flat().length}, Reposts: ${Object.values(reposts).flat().length}, Follows: ${Object.values(follows).flat().length}, Like-days: ${Object.keys(likeCounts).length}`);
}

main().catch(console.error);
