// Claude Code: what the owner typed in each project's sessions, from the prompts parse-claude-code.js saves out of
// the local transcripts (_raw/claude-code/prompts.jsonl and sessions.json; Claude Code deletes transcripts after a
// while, so the saved prompts are the record). One record per prompt; source-dump.js prints them per project.
// Timeline: one line per project per day, with its counts and each session's title and first real prompt; a
// later run updates the counts in place and keeps any summary a rollup added after them.

const path = require('path');
const fs = require('fs');
const { loadClaudeCode } = require('../scripts/lib/claude-code');

const SRC = '_raw/claude-code/prompts.jsonl';
// the first sentence or so of a prompt
function snippet(text, max = 150) {
  const t = text.replace(/@"?[^"\s]*[\\/]([^"\\/\s]+)"?/g, '[file: $1]').replace(/<pasted_content[^>]*>[\s\S]*?<\/pasted_content>/g, '[pasted text]')
    .replace(/(\(\w+\)\s*)?[\w.-]+@[\w.-]+:[^\s$#]*[$#]/g, '$')   // shell prompts in pasted terminal output
    .replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max), end = cut.search(/[.!?](\s|$)(?![\s\S]*[.!?](\s|$))/);
  return end > 50 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
}
const COUNTS = /\d+ prompts? in \d+ sessions?/;

module.exports = {
  id: 'claude-code',
  name: 'Claude Code prompts',
  describe: 'saved from ~/.claude/projects by scripts/parse-claude-code.js into _raw/claude-code/',
  folder: 'claude-code',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'claude-code', 'prompts.jsonl')),
  dedupe: 'label',
  dump: 'thread',

  *read(ctx) {
    const { prompts, sessions } = loadClaudeCode(ctx.RAW);
    for (const p of prompts) {
      const title = sessions[p.session]?.title;
      yield {
        id: p.uuid, kind: 'prompt', time: Date.parse(p.ts),
        thread: `Claude Code: ${p.project}`, author: `${ctx.config.owner.name}${title ? ` ("${title}")` : ''}`,
        text: p.text.length > 4000 ? `${p.text.slice(0, 4000)} …[${p.text.length - 4000} more chars]` : p.text,
        data: { project: p.project, session: p.session, full: p.text, title, day: p.ts.slice(0, 10) },
        ref: { file: `${SRC} (${p.project})` },
      };
    }
  },

  lines(records) {
    const by = new Map();
    // filed by the prompt's own UTC date (its timestamp's first ten characters), as before
    for (const r of records) (by.get(r.data.project) || by.set(r.data.project, []).get(r.data.project)).push(r);
    return [...by].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([project, list]) => {
      const bySession = new Map();
      for (const p of list) (bySession.get(p.data.session) || bySession.set(p.data.session, []).get(p.data.session)).push(p);
      const parts = [...bySession.values()].map((ps) => {
        const first = ps.find((p) => p.data.full.length >= 25 && !p.data.full.startsWith('/')) || ps[0];
        return `${first.data.title ? `"${first.data.title}": ` : ''}${snippet(first.data.full)}`;
      });
      const n = list.length, s = bySession.size;
      const counts = `${n} ${n === 1 ? 'prompt' : 'prompts'} in ${s} ${s === 1 ? 'session' : 'sessions'}`;
      return { label: `Claude Code (${project})`, text: `${counts} — ${parts.join('; ')}`, ref: list[0].ref,
        replaces: (old) => old.replace(COUNTS, counts) };   // the new counts; whatever follows them stays
    });
  },
};
