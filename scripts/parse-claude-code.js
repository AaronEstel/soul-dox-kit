#!/usr/bin/env node
// Parse local Claude Code transcripts into per-project-per-day stubs in timeline/daily/.
//   ~/.claude/projects/<project>/<session>.jsonl   (one JSON object per line; often hundreds of MB)
//
// Only what the owner typed is kept: task notifications, messages from other sessions, compaction
// summaries, local-command output and injected reminders are dropped. Claude Code deletes
// transcripts after cleanupPeriodDays (30 by default; raise it in Claude Code's settings), so each run
// also merges the prompts into _raw/claude-code/prompts.jsonl and session titles into
// sessions.json, which keep them after the transcripts are gone.
// Days are filed by UTC like the other parsers; `node scripts/source-dump.js YYYY-MM --only=claude-code`
// prints the prompts in local time. Re-runs update a day's counts in place; --rewrite regenerates
// the stubs from scratch (dropping any summaries added to them).
//
// Usage: node scripts/parse-claude-code.js [--projects=DIR] [--rewrite]
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');
const { loadClaudeCode, projectOf } = require('./lib/claude-code');
const { DATA } = require('./lib/paths');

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
const OUT = path.join(RAW, 'claude-code');
const SRC = '_raw/claude-code/prompts.jsonl';
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const projArg = process.argv.find((a) => a.startsWith('--projects='));
const PROJECTS = projArg ? projArg.slice(11) : path.join(os.homedir(), '.claude', 'projects');
const REWRITE = process.argv.includes('--rewrite');

// Lines that reach the transcript as a user turn but weren't typed by the owner.
const INJECTED = /^(<task-notification|<local-command-|<bash-stdout|<bash-stderr|Another Claude session sent a message|This session is being continued|\[Request interrupted|Caveat: The messages below)/;

// The text the owner typed in a user line, or '' if the line isn't a typed prompt.
function promptText(o) {
  if (o.type !== 'user' || !o.message || o.isMeta || o.isCompactSummary || o.isSidechain) return '';
  if (o.origin && typeof o.origin === 'object' && o.origin.kind && o.origin.kind !== 'human') return '';
  const c = o.message.content;
  let text = typeof c === 'string' ? c : (c || []).filter((p) => p.type === 'text').map((p) => p.text).join('\n');
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<(ide_[a-z_]+)>[\s\S]*?<\/\1>/g, '').trim();
  if (!text || INJECTED.test(text)) return '';
  // Slash commands: keep the ones given arguments ("/rollup 2024-06"); bare /model, /compact etc. are noise.
  const cmd = text.match(/<command-name>([^<]*)<\/command-name>/);
  if (cmd) {
    const args = (text.match(/<command-args>([\s\S]*?)<\/command-args>/) || [])[1] || '';
    return args.trim() ? `${cmd[1].trim()} ${args.trim()}` : '';
  }
  const bash = text.match(/^<bash-input>([\s\S]*?)<\/bash-input>$/);
  if (bash) return `! ${bash[1].trim()}`;
  return text;
}

// Session titles: a /rename title wins, else Claude Code's own (ai-title lines also carry subagent
// names, which show up as agent-name lines too, so those are left out).
function pickTitle(t) {
  if (t.custom) return t.custom;
  const counts = {};
  for (const a of t.ai) if (!t.agents.has(a)) counts[a] = (counts[a] || 0) + 1;
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : '';
}

// Claude Code names a transcript folder after the directory the session was launched in, with every
// character other than a letter or digit turned into "-". That directory names the project, even when
// the session later cd's into a subfolder.
const encodeDir = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();

async function scanFile(file, folder, prompts, titles) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  const found = [];
  let launch = null, firstCwd = null;
  for await (const line of rl) {
    // Most lines are assistant turns and tool results; skip them without parsing.
    if (!/"type":"(user|ai-title|custom-title|agent-name)"/.test(line)) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'ai-title' || o.type === 'custom-title' || o.type === 'agent-name') {
      const t = titles[o.sessionId] || (titles[o.sessionId] = { custom: '', ai: [], agents: new Set() });
      if (o.type === 'custom-title' && o.customTitle) t.custom = o.customTitle;
      if (o.type === 'ai-title' && o.aiTitle) t.ai.push(o.aiTitle);
      if (o.type === 'agent-name' && o.agentName) t.agents.add(o.agentName);
      continue;
    }
    if (o.cwd) {
      firstCwd ||= o.cwd;
      if (!launch && encodeDir(o.cwd) === folder.toLowerCase()) launch = o.cwd;
    }
    const text = promptText(o);
    if (!text || !o.uuid || !o.timestamp) continue;
    found.push({ uuid: o.uuid, session: o.sessionId, project: '', ts: o.timestamp, branch: o.gitBranch || undefined, text });
  }
  const project = projectOf(launch || firstCwd, folder);
  for (const p of found) prompts.set(p.uuid, { ...p, project });
}

// First sentence or so of a prompt, for the daily stub.
function snippet(text, max = 150) {
  let t = text.replace(/@"?[^"\s]*[\\/]([^"\\/\s]+)"?/g, '[file: $1]').replace(/<pasted_content[^>]*>[\s\S]*?<\/pasted_content>/g, '[pasted text]')
    .replace(/(\(\w+\)\s*)?[\w.-]+@[\w.-]+:[^\s$#]*[$#]/g, '$') // shell prompts in pasted terminal output
    .replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = cut.search(/[.!?](\s|$)(?![\s\S]*[.!?](\s|$))/);
  return end > 50 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '…';
}

// A day's line for one project: counts, then each session's title and the first real prompt that day.
function stubLine(project, list, sessions) {
  const bySession = new Map();
  for (const p of list) (bySession.get(p.session) || bySession.set(p.session, []).get(p.session)).push(p);
  const parts = [];
  for (const [sid, ps] of bySession) {
    const first = ps.find((p) => p.text.length >= 25 && !p.text.startsWith('/')) || ps[0];
    const title = sessions[sid]?.title;
    parts.push(`${title ? `"${title}": ` : ''}${snippet(first.text)}`);
  }
  const n = list.length, s = bySession.size;
  return `- **Claude Code (${project})**: ${n} ${n === 1 ? 'prompt' : 'prompts'} in ${s} ${s === 1 ? 'session' : 'sessions'} — ${parts.join('; ')} — *Source: ${SRC} (${project})*`;
}

// Add the line, or if the project already has a line that day, update its counts and keep the rest
// (it may carry a summary added during a rollup).
function writeDay(filePath, dateStr, line, project) {
  line = redactDeadnames(maskPII(line));
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${line}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const label = `- **Claude Code (${project})**: `;
  const at = existing.indexOf(label);
  if (at >= 0) {
    const eol = existing.indexOf('\n', at);
    const old = existing.slice(at, eol < 0 ? undefined : eol);
    const counts = line.match(/^- \*\*[^*]+\*\*: (\d+ prompts? in \d+ sessions?)/)[1];
    const updated = old.replace(/\d+ prompts? in \d+ sessions?/, counts);
    if (updated === old) return 'skipped';
    fs.writeFileSync(filePath, existing.slice(0, at) + updated + (eol < 0 ? '' : existing.slice(eol)));
    return 'updated';
  }
  // keep new events above any ## Notes section
  const notes = existing.search(/\n## Notes\b/);
  const out = notes < 0 ? existing.trimEnd() + '\n' + line + '\n'
    : existing.slice(0, notes).trimEnd() + '\n' + line + '\n' + existing.slice(notes);
  fs.writeFileSync(filePath, out);
  return 'updated';
}

async function main() {
  // Start from what earlier runs saved, so prompts from deleted transcripts stay.
  const saved = loadClaudeCode(RAW);
  const prompts = new Map(saved.prompts.map((p) => [p.uuid, p]));
  const sessions = { ...saved.sessions };
  const titles = {};
  let files = 0;
  for (const folder of fs.existsSync(PROJECTS) ? fs.readdirSync(PROJECTS) : []) {
    const dir = path.join(PROJECTS, folder);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) {
      await scanFile(path.join(dir, f), folder, prompts, titles);
      files++;
    }
  }
  for (const [sid, t] of Object.entries(titles)) {
    const title = pickTitle(t);
    if (title) sessions[sid] = { ...sessions[sid], title };
  }
  const all = [...prompts.values()].sort((a, b) => a.ts.localeCompare(b.ts));
  for (const p of all) {
    const s = sessions[p.session] || (sessions[p.session] = {});
    s.project = p.project;
    if (!s.first || p.ts < s.first) s.first = p.ts;
    if (!s.last || p.ts > s.last) s.last = p.ts;
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'prompts.jsonl'), all.map((p) => JSON.stringify(p)).join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'sessions.json'), JSON.stringify(sessions, null, 1));

  // --rewrite: drop the stubs earlier runs wrote (and any summaries added to them) so they're regenerated.
  if (REWRITE) {
    let n = 0;
    for (const f of fs.readdirSync(TIMELINE_DIR).filter((f) => f.endsWith('.md'))) {
      const file = path.join(TIMELINE_DIR, f);
      const md = fs.readFileSync(file, 'utf8');
      if (!md.includes(`*Source: ${SRC} (`)) continue;
      fs.writeFileSync(file, md.split('\n').filter((l) => !l.includes(`*Source: ${SRC} (`)).join('\n'));
      n++;
    }
    console.log(`--rewrite: cleared Claude Code stubs from ${n} day files`);
  }

  const byDay = {};
  for (const p of all) ((byDay[p.ts.slice(0, 10)] ||= {})[p.project] ||= []).push(p);
  const tally = { created: 0, updated: 0, skipped: 0 };
  let stubs = 0;
  for (const d of Object.keys(byDay).sort()) {
    for (const [project, list] of Object.entries(byDay[d]).sort()) {
      const line = stubLine(project, list, sessions);
      for (let i = 0; ; i++) {
        try { tally[writeDay(path.join(TIMELINE_DIR, `${d}.md`), d, line, project)]++; break; } catch (e) { if (i >= 4) throw e; } // Windows: transient UNKNOWN
      }
      stubs++;
    }
  }
  console.log(`${files} transcripts → ${all.length} prompts (${saved.prompts.length} saved before) in ${Object.keys(sessions).length} sessions`);
  console.log(`${stubs} project-day stubs over ${Object.keys(byDay).length} dates — Created: ${tally.created}, Updated: ${tally.updated}, Skipped: ${tally.skipped}`);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { promptText };
