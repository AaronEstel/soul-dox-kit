#!/usr/bin/env node
// Parse Gmail mbox into daily timeline entries.
// Extracts subject, sender, date for each email. Skips Spam and Trash.

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const readline = require('readline');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const MBOX = path.join(RAW, 'google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC = '_raw/google/extracted/Takeout/Mail/All mail Including Spam and Trash.mbox';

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

// Decode MIME encoded-words: =?UTF-8?B?...?= or =?UTF-8?Q?...?=
function decodeMime(s) {
  if (!s) return '';
  return s.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, _charset, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') return Buffer.from(text, 'base64').toString('utf8');
      return text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    } catch { return text; }
  }).trim();
}

// Extract display name or email from From: header value
function parseFrom(from) {
  if (!from) return '';
  const named = from.match(/"([^"]+)"\s*</) || from.match(/^([^<"@,]+?)\s*</);
  if (named) return named[1].trim();
  const email = from.match(/<([^>]+)>/) || from.match(/([^\s,]+@[^\s,]+)/);
  return email ? email[1].trim() : from.trim();
}

// RFC 2822 date → "YYYY-MM-DD" (UTC)
function parseDate(s) {
  if (!s) return null;
  const d = new Date(s.trim());
  if (isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

// -----------------------------------------------------------------------
// Stream the mbox
// -----------------------------------------------------------------------
const byDate = {}; // date → { received: [{from, subject}], sent: [{to, subject}] }

let total = 0, skipped = 0;
let curHeaders = {};
let curHeaderKey = null;
let inHeaders = false;

function processMessage(headers) {
  const labels = (headers['x-gmail-labels'] || '').toLowerCase();
  if (labels.includes('spam') || labels.includes('trash')) { skipped++; return; }

  const isSent = labels.includes('sent');
  const date = parseDate(headers['date']);
  // Gmail opened in April 2004; earlier Date headers are spam with forged dates.
  if (!date || date < '2004-04-01') { skipped++; return; }

  const subject = decodeMime(headers['subject'] || '(no subject)').slice(0, 100);
  const from = decodeMime(parseFrom(headers['from'] || ''));
  const to = decodeMime(parseFrom(headers['to'] || ''));

  if (!byDate[date]) byDate[date] = { received: [], sent: [] };
  if (isSent) {
    byDate[date].sent.push({ to, subject });
  } else {
    byDate[date].received.push({ from, subject });
  }
  total++;
}

const rl = readline.createInterface({
  input: fs.createReadStream(MBOX),
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  // mbox message separator
  if (/^From \S+ \w{3} \w{3}/.test(line)) {
    if (inHeaders && Object.keys(curHeaders).length) processMessage(curHeaders);
    curHeaders = {};
    curHeaderKey = null;
    inHeaders = true;
    return;
  }

  if (!inHeaders) return;

  // End of headers
  if (line === '') {
    if (Object.keys(curHeaders).length) processMessage(curHeaders);
    curHeaders = {};
    curHeaderKey = null;
    inHeaders = false;
    return;
  }

  // Folded header continuation
  if ((line[0] === ' ' || line[0] === '\t') && curHeaderKey) {
    curHeaders[curHeaderKey] += ' ' + line.trim();
    return;
  }

  // New header
  const colon = line.indexOf(':');
  if (colon > 0) {
    curHeaderKey = line.slice(0, colon).toLowerCase();
    const val = line.slice(colon + 1).trimStart();
    // Only keep headers we care about
    if (['date', 'from', 'to', 'subject', 'x-gmail-labels'].includes(curHeaderKey)) {
      curHeaders[curHeaderKey] = val;
    } else {
      curHeaderKey = null;
    }
  }
});

rl.on('close', () => {
  // Handle last message if file ends without blank line
  if (inHeaders && Object.keys(curHeaders).length) processMessage(curHeaders);

  console.log(`Processed: ${total} emails, skipped: ${skipped}`);
  console.log(`Dates: ${Object.keys(byDate).length}`);

  let created = 0, updated = 0, skippedFiles = 0;

  for (const [date, data] of Object.entries(byDate).sort()) {
    const lines = [];

    if (data.received.length) {
      const show = data.received.slice(0, 3).map(e => `${e.from} — "${e.subject}"`).join(' · ');
      const more = data.received.length > 3 ? ` (+${data.received.length - 3} more)` : '';
      lines.push(`- **Gmail**: ${data.received.length} received — ${show}${more} — *Source: ${SRC}*`);
    }

    if (data.sent.length) {
      const show = data.sent.slice(0, 3).map(e => `"${e.subject}"`).join(' · ');
      const more = data.sent.length > 3 ? ` (+${data.sent.length - 3} more)` : '';
      lines.push(`- **Gmail (sent)**: ${data.sent.length} sent — ${show}${more} — *Source: ${SRC}*`);
    }

    const result = appendLines(path.join(TIMELINE_DIR, `${date}.md`), date, lines);
    if (result === 'created') created++;
    else if (result === 'updated') updated++;
    else skippedFiles++;
  }

  console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skippedFiles}`);
});
