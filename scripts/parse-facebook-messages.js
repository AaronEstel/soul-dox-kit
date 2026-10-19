#!/usr/bin/env node
// For every Messenger thread, write a dated stub to the daily timeline:
//   - **Messenger: [Thread Name]** — *Source: path/to/message_N.json*
// Does NOT extract message content — that's for monthly ingest.
// One stub per thread per day (deduped). Skips days already stubbed for that thread.

const fs = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const BASE = DATA;
const MESSAGES_BASE = path.join(BASE, '_raw/facebook/extracted/your_facebook_activity/messages');
const TIMELINE_DIR = path.join(BASE, 'timeline/daily');
const REL_BASE = '_raw/facebook/extracted/your_facebook_activity/messages';

function fixEncoding(str) {
  if (typeof str !== 'string') return str;
  try { return Buffer.from(str, 'latin1').toString('utf8'); } catch { return str; }
}

function toDateStr(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}

function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }

// Collect all thread folders across inbox and e2ee_cutover
const THREAD_DIRS = ['inbox', 'e2ee_cutover'];
const threads = [];

for (const bucket of THREAD_DIRS) {
  const bucketPath = path.join(MESSAGES_BASE, bucket);
  if (!fs.existsSync(bucketPath)) continue;
  for (const threadFolder of fs.readdirSync(bucketPath)) {
    const threadPath = path.join(bucketPath, threadFolder);
    if (!fs.statSync(threadPath).isDirectory()) continue;
    const msgFiles = fs.readdirSync(threadPath).filter(f => f.match(/^message_\d+\.json$/));
    if (msgFiles.length === 0) continue;
    threads.push({ bucket, threadFolder, threadPath, msgFiles });
  }
}

console.log(`Found ${threads.length} threads`);

ensureDir(TIMELINE_DIR);

let filesWritten = 0;
let stubsAdded = 0;

for (const { bucket, threadFolder, threadPath, msgFiles } of threads) {
  // Read all message files for this thread, collecting date → source file mapping
  const dateToFile = {}; // dateStr → relative path of the message file

  for (const msgFile of msgFiles) {
    const filePath = path.join(threadPath, msgFile);
    const relPath = `${REL_BASE}/${bucket}/${threadFolder}/${msgFile}`;
    let data;
    try { data = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { continue; }

    const title = fixEncoding(data.title || threadFolder);
    const messages = data.messages || [];

    for (const msg of messages) {
      if (!msg.timestamp_ms) continue;
      const dateStr = toDateStr(msg.timestamp_ms);
      if (!dateToFile[dateStr]) {
        dateToFile[dateStr] = { relPath, title };
      }
    }
  }

  // Get the thread title from the first file (more reliable)
  let threadTitle = threadFolder;
  try {
    const firstFile = path.join(threadPath, msgFiles[0]);
    const d = JSON.parse(fs.readFileSync(firstFile, 'utf8'));
    threadTitle = fixEncoding(d.title || threadFolder);
  } catch {}

  // Write stubs to daily timeline files
  for (const [dateStr, { relPath }] of Object.entries(dateToFile)) {
    const filePath = path.join(TIMELINE_DIR, `${dateStr}.md`);
    const stubLine = `- **Messenger: ${threadTitle}** — *Source: ${relPath}*`;

    if (fs.existsSync(filePath)) {
      const existing = fs.readFileSync(filePath, 'utf8');
      // Skip if this thread is already stubbed for this date
      if (existing.includes(`Messenger: ${threadTitle}`)) continue;
      fs.writeFileSync(filePath, existing.trimEnd() + '\n' + stubLine + '\n');
    } else {
      fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${stubLine}\n`);
      filesWritten++;
    }
    stubsAdded++;
  }
}

console.log(`Done. New files: ${filesWritten}, stubs added: ${stubsAdded}`);
