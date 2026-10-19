#!/usr/bin/env node
// Parse Reddit export CSVs (posts + comments) from both accounts into daily timeline.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');

const REDDIT_DIR = path.join(RAW, 'reddit');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');

// The owner's accounts: [{ dir: <folder under _raw/reddit>, handle: 'u/name' }] (config.reddit.accounts).
const ACCOUNTS = config.reddit.accounts;

// Full CSV parser that handles quoted fields containing newlines and commas.
function parseCSV(content) {
  const rows = [];
  let fields = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < content.length) {
    const ch = content[i];
    if (ch === '"') {
      if (inQuotes && content[i + 1] === '"') { current += '"'; i += 2; continue; }
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else if ((ch === '\n' || (ch === '\r' && content[i + 1] === '\n')) && !inQuotes) {
      if (ch === '\r') i++; // skip \r in \r\n
      fields.push(current);
      current = '';
      if (fields.some(f => f !== '') || rows.length === 0) rows.push(fields);
      fields = [];
    } else {
      current += ch;
    }
    i++;
  }
  // final field/row
  fields.push(current);
  if (fields.some(f => f !== '')) rows.push(fields);

  const headers = rows[0];
  return rows.slice(1).map(values => {
    const obj = {};
    headers.forEach((h, i) => obj[h] = (values[i] || '').replace(/\r/g, '').trim());
    return obj;
  });
}

// "2018-07-31 01:24:43 UTC" → "2018-07-31"
function dateStr(raw) { return raw.slice(0, 10); }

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

const byDate = {};
function addEntry(d, line) {
  if (!byDate[d]) byDate[d] = [];
  byDate[d].push(line);
}

for (const account of ACCOUNTS) {
  const base = path.join(REDDIT_DIR, account.dir);
  const src = rel => `_raw/reddit/${account.dir}/${rel}`;

  // Posts
  const posts = parseCSV(fs.readFileSync(path.join(base, 'posts.csv'), 'utf8'));
  for (const p of posts) {
    if (!p.date) continue;
    const title = p.title?.trim() || '';
    const body = p.body?.trim() || '';
    const sub = p.subreddit?.trim() || '';
    const snippet = body.length > 200 ? body.slice(0, 200) + '…' : body;
    const text = snippet ? `${title} — ${snippet}` : title;
    addEntry(dateStr(p.date),
      `- **Reddit Post** (${account.handle}, r/${sub}): ${text} — *Source: ${src('posts.csv')}*`);
  }

  // Comments
  const comments = parseCSV(fs.readFileSync(path.join(base, 'comments.csv'), 'utf8'));
  for (const c of comments) {
    if (!c.date) continue;
    const body = c.body?.trim() || '';
    const sub = c.subreddit?.trim() || '';
    const snippet = body.length > 200 ? body.slice(0, 200) + '…' : body;
    addEntry(dateStr(c.date),
      `- **Reddit Comment** (${account.handle}, r/${sub}): "${snippet}" — *Source: ${src('comments.csv')}*`);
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
console.log(`Total dates: ${Object.keys(byDate).length}`);
