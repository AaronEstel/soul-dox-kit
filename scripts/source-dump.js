#!/usr/bin/env node
// Print the full raw content for a period across sources, for reading before
// writing summaries/dossiers. Read-only.
//
// Usage:
//   node scripts/source-dump.js 2009-07            # one month
//   node scripts/source-dump.js 2008               # whole year
//   node scripts/source-dump.js 2009-07 --only=messenger,twitter
//
// Sources so far: facebook posts/notes/comments, messenger (all thread folders, plus the
// encrypted chats from secure storage),
// twitter tweets + DMs, reddit comments/posts/PMs, Google Chat, Keep,
// Instagram DMs, Discord (both sides where a DiscordChatExporter log exists), Telegram, Claude Code prompts, Roam daily pages, old
// blogs (config.blogs), old journals (config.journals), old documents (config.documents), an LG feature phone's texts (config.devices.lgSms) and the
// texts and calls from Android phones (config.devices.smsExports). Twitter replies show the tweet they answer and
// liked replies sit on the day they were posted, once fetch-twitter-context.js has run.
// Add adapters as later years need them. Netflix, Amazon, Google Calendar, YouTube and Meta Quest
// daily entries already carry their full content, so they're read from the daily files.
// Times are shown in config.timezone.

const fs   = require('fs');
const path = require('path');
const { dumpRecords } = require('./lib/plugins');
const { loadClaudeCode } = require('./lib/claude-code');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

const period = process.argv[2];
if (!/^\d{4}(-\d{2})?$/.test(period || '')) {
  console.error('Usage: node scripts/source-dump.js YYYY[-MM] [--only=a,b]');
  process.exit(1);
}
const onlyArg = process.argv.find(a => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;
const want = s => !ONLY || ONLY.has(s);

// _raw/ is gitignored, so from a worktree look upward for it
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const RAW = findRaw();
const FB  = path.join(RAW, 'facebook/extracted/your_facebook_activity');

const start = new Date(`${period.length === 4 ? `${period}-01` : period}-01T00:00:00-05:00`).getTime();
const end = (() => {
  const d = new Date(start);
  period.length === 4 ? d.setUTCFullYear(d.getUTCFullYear() + 1) : d.setUTCMonth(d.getUTCMonth() + 1);
  return d.getTime();
})();
const inRange = ms => ms >= start && ms < end;

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});
function stamp(ms) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}

// Facebook exports store UTF-8 bytes as latin1 code points
const fixFb = s => (s && /[\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s || '');
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));

const byDay = {};   // day → [{ms, line}]
const threads = []; // { title, msgs: [{ms, line}] }
function add(ms, line) {
  const { day, time } = stamp(ms);
  (byDay[day] ||= []).push({ ms, line: `[${time}] ${line}` });
}

// ── Source plugins (sources/*.js; docs/plugins.md): dump: 'thread' as conversations, 'posts' as entries. Most
//    sources are here now (Messenger, Twitter, Discord, Instagram, Facebook, Reddit, Google Chat, Keep, Roam,
//    texts and calls, Telegram); the blocks below are the ones not yet ported. ──
{
  const { threads: pt, posts } = dumpRecords(inRange, want);
  for (const t of pt) {
    threads.push({
      title: t.title,
      msgs: t.msgs.map(m => {
        const { day, time } = stamp(m.ms);
        return { ms: m.ms, line: `${day} ${time} ${m.author}: ${m.text}` };
      }),
    });
  }
  for (const p of posts) add(p.ms, p.text);
}

// ── Claude Code: what the owner typed in each project's sessions (saved by parse-claude-code.js) ──
if (want('claude-code')) {
  const { prompts, sessions } = loadClaudeCode(RAW);
  const byProject = {};
  for (const p of prompts) {
    const ms = Date.parse(p.ts);
    if (inRange(ms)) (byProject[p.project] ||= []).push({ ...p, ms });
  }
  for (const [project, list] of Object.entries(byProject)) {
    threads.push({
      title: `Claude Code: ${project}`,
      msgs: list.map(p => {
        const { day, time } = stamp(p.ms);
        const title = sessions[p.session]?.title;
        const text = p.text.length > 4000 ? `${p.text.slice(0, 4000)} …[${p.text.length - 4000} more chars]` : p.text;
        return { ms: p.ms, line: `${day} ${time} ${config.owner.name}${title ? ` ("${title}")` : ''}: ${text}` };
      }),
    });
  }
}

// ── Old documents (config.documents; see lib/documents.js): each one's text on the day of its last save, a
//    line on the day it was begun, and its dated comments and tracked changes. Files the journals reader
//    covers keep only those last two (their entries print below). ──
if (want('documents')) {
  const { loadDocuments } = require('./lib/documents');
  const { maskPII } = require('./lib/pii');
  const { redactDeadnames } = require('./redact-deadname');
  const CAP = 20000;
  const scrub = s => redactDeadnames(maskPII(s));
  for (const d of loadDocuments(RAW)) {
    const name = d.rel.split('/').slice(-3).join('/');
    const facts = [d.started && `begun ${stamp(d.started).day}`, `last saved ${stamp(d.fileSaved).day}`, d.revisions > 1 && `${d.revisions} saves`,
      d.editMinutes && `${d.editMinutes} min of editing`, d.words && `${d.words} words`].filter(Boolean).join(', ');
    if (inRange(d.fileSaved) && !d.journal) {
      const text = d.text.length > CAP ? `${d.text.slice(0, CAP)}\n…[${d.text.length - CAP} more characters in _raw/${d.rel}]` : d.text;
      add(d.fileSaved, scrub(`Document "${name}" saved (${facts}):\n${text}`));
    }
    if (d.started && inRange(d.started) && stamp(d.started).day !== stamp(d.fileSaved).day) add(d.started, scrub(`Document "${name}" begun (${facts.replace(/^begun [\d-]+, /, '')}; its text is on that day)`));
    for (const c of d.changes) {
      if (c.ms && inRange(c.ms)) add(c.ms, scrub(`${c.type === 'comment' ? 'Comment' : c.type === 'insert' ? 'Tracked insertion' : 'Tracked deletion'} in "${name}": ${c.text}`));
    }
  }
}

// ── Old blogs (config.blogs), recovered from the Wayback Machine ──
if (want('blogs')) {
  const { loadBlogs } = require('./lib/old-blogs');
  for (const blog of loadBlogs(RAW)) {
    for (const p of blog.posts) {
      const ms = Date.parse(p.date);
      if (inRange(ms)) add(ms, `Blog post (${blog.name}) "${p.title}"${p.untimed ? ' (date only)' : ''}:\n${p.text || '(text not archived)'}`);
      for (const c of p.comments) {
        const cms = c.date ? Date.parse(c.date) : NaN;
        if (inRange(cms)) add(cms, `Blog comment (${blog.name}) by ${c.author} on "${p.title}": ${c.text}`);
      }
    }
  }
}

// ── Journals from the external drive backed up in 2012 (2006–2010; see lib/old-journals.js) ──
if (want('journals')) {
  const { loadJournals } = require('./lib/old-journals');
  for (const j of loadJournals(RAW)) {
    const ms = Date.parse(`${j.date}T12:00:00-05:00`);
    if (inRange(ms)) add(ms, `${j.title} (date only; ${j.source}):\n${j.text}`);
  }
}

// ── Output ── (links fetch-links.js has read get their title and description after them)
const { loadStore: loadLinks, annotate } = require('./lib/links');
const LINKS = loadLinks(DATA);
for (const day of Object.keys(byDay).sort()) {
  console.log(`\n## ${day}`);
  for (const { line } of byDay[day].sort((a, b) => a.ms - b.ms)) console.log(annotate(line, LINKS));
}
for (const t of threads.sort((a, b) => a.msgs[0].ms - b.msgs[0].ms)) {
  console.log(`\n### ${t.title} — ${t.msgs.length} messages`);
  for (const { line } of t.msgs.sort((a, b) => a.ms - b.ms)) console.log(annotate(line, LINKS));
}
