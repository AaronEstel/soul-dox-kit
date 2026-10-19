// Read the Claude Code prompts saved by parse-claude-code.js (_raw/claude-code/) for source-dump.js and the viewer.

const fs = require('fs');
const path = require('path');

// A project's display name from the session's working directory: worktrees count as their repo,
// the home folder is "home". Falls back to the transcript folder name ("c--Users-jane-workspace-myproject").
function projectOf(cwd, folder) {
  if (cwd) {
    const base = cwd.split(/[\\/]\.claude[\\/]worktrees[\\/]/)[0].replace(/[\\/]+$/, '');
    if (/^[a-z]:[\\/]Users[\\/][^\\/]+$/i.test(base) || /^\/(root|home\/[^/]+)$/.test(base)) return 'home';
    const name = base.split(/[\\/]/).pop();
    if (name) return name;
  }
  return (folder || '').replace(/^.*?-workspace-/i, '').replace(/--claude-worktrees-.*$/, '') || 'unknown';
}

// { prompts: [{ uuid, session, project, ts, branch, text }], sessions: { id: { project, title, first, last } } },
// cached by file size and time.
let memo = { key: '', data: { prompts: [], sessions: {} } };
function loadClaudeCode(rawDir) {
  const f = path.join(rawDir, 'claude-code', 'prompts.jsonl');
  const sf = path.join(rawDir, 'claude-code', 'sessions.json');
  if (!fs.existsSync(f)) return { prompts: [], sessions: {} };
  const st = fs.statSync(f);
  const key = `${st.size}:${st.mtimeMs}`;
  if (memo.key === key) return memo.data;
  const prompts = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const sessions = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : {};
  memo = { key, data: { prompts, sessions } };
  return memo.data;
}

module.exports = { loadClaudeCode, projectOf };
