#!/usr/bin/env node
// Parse Chrome browsing history into daily timeline entries.
// Groups by day, shows unique domains visited.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const CHROME_DIR = path.join(RAW, 'google/extracted/Takeout/Chrome');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = '_raw/google/extracted/Takeout/Chrome/History.json';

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

function extractDomain(url) {
  try {
    const { hostname } = new URL(url);
    return hostname.replace(/^www\./, '');
  } catch { return null; }
}

const histFile = path.join(CHROME_DIR, 'History.json');
const data = JSON.parse(fs.readFileSync(histFile, 'utf8'));
const history = data['Browser History'] || [];

const byDate = {};
for (const entry of history) {
  if (!entry.time_usec) continue;
  const date = new Date(entry.time_usec / 1000).toISOString().slice(0, 10);
  const domain = extractDomain(entry.url);
  if (!domain) continue;
  if (!byDate[date]) byDate[date] = { total: 0, domains: new Map() };
  byDate[date].total++;
  byDate[date].domains.set(domain, (byDate[date].domains.get(domain) || 0) + 1);
}

let created = 0, updated = 0, skipped = 0;
for (const [date, { total, domains }] of Object.entries(byDate).sort()) {
  const topDomains = [...domains.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([d]) => d)
    .join(', ');
  const uniqueCount = domains.size;
  const more = uniqueCount > 5 ? ` (+${uniqueCount - 5} more)` : '';
  const line = `- **Chrome**: ${total} pages across ${uniqueCount} sites — ${topDomains}${more} — *Source: ${SRC}*`;

  const result = appendLines(path.join(TIMELINE_DIR, `${date}.md`), date, [line]);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`History entries: ${history.length} across ${Object.keys(byDate).length} dates`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
