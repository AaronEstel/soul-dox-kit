#!/usr/bin/env node
// MCP server (stdio) that lets an AI assistant search and read the archive: Claude Code in the data repo (its
// .mcp.json), Claude Desktop, or any other MCP client. Everything runs locally; it only reads the index from
// build-index.js and the archive's markdown.
//
// Tools:
//   search_archive  hybrid meaning + keyword search over the timeline, summaries, dossiers and memory docs
//                   (and messages, when the index was built with --messages)
//   read_archive    read a file of the archive (timeline/, people/, memory/, life/) by path and line range; a day
//                   (timeline/daily/YYYY-MM-DD.md) comes as it reads, with its generated lines, and a dossier
//                   (people/<slug>.md) with the section generated from the person's tags
//
// Register it (data repo's .mcp.json; SOULDOX_DATA is only used when the client starts it outside the data repo):
//   { "mcpServers": { "soul-dox": { "command": "node", "args": ["<kit>/scripts/mcp-archive.js"],
//                                    "env": { "SOULDOX_DATA": "<data repo>" } } } }

// stdout carries the protocol; anything a library logs goes to stderr
console.log = console.info = console.warn = console.error;

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { DATA, INDEX } = require('./lib/paths');
const config = require('./lib/config');
const { openIndex, search } = require('./lib/search');

const OWNER = config.owner.name || 'the owner';
const READABLE = ['timeline', 'people', 'memory', 'life'];
const KINDS = ['day', 'activity', 'month', 'year', 'person', 'memory', 'life', 'message', 'link'];
const META = path.join(INDEX, 'meta.json');
const hasMessages = (() => { try { return JSON.parse(fs.readFileSync(META, 'utf8')).messages; } catch { return false; } })();

let ix = null, ixStamp = null, daysChecked = 0;
function index() {
  const stamp = fs.existsSync(META) ? fs.statSync(META).mtimeMs : null;
  if (!ix || stamp !== ixStamp) { ix = openIndex(); ixStamp = stamp; }   // reopen after a rebuild
  return ix;
}

const TOOLS = [
  {
    name: 'search_archive',
    description: `Search ${OWNER}'s personal life archive (day-by-day timeline, monthly and yearly summaries, dossiers on people, memory documents${hasMessages ? ', and the full text of messages and posts' : ''}) by meaning and keywords. Use it for questions about ${OWNER}'s life, past events, people, feelings, projects or "when did…" questions. Returns passages with their date and file; open a file with read_archive for the full context. Put names or exact phrases in "double quotes" to require them.${hasMessages ? ' Message passages are raw text (identifiers masked, former names replaced): when quoting one into the archive, apply its rules on pronouns too.' : ''}`,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A question or description of what to find, e.g. "first time talking about moving across the country"' },
        limit: { type: 'integer', minimum: 1, maximum: 30, default: 8, description: 'How many passages to return' },
        from: { type: 'string', description: 'Only passages on or after this date: YYYY, YYYY-MM or YYYY-MM-DD' },
        to: { type: 'string', description: 'Only passages on or before this date: YYYY, YYYY-MM or YYYY-MM-DD' },
        kinds: { type: 'array', items: { type: 'string', enum: KINDS }, description: 'Only these kinds: day (daily timeline), activity (the daily files\' logs of searches, pages, plays and watches), month/year (summaries), person (dossiers), memory, life, message (raw messages and posts), link (what a shared link pointed to: title, description and the start of the page)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_archive',
    description: `Read a file from ${OWNER}'s archive by its path as search_archive reports it (e.g. timeline/daily/2016-03-07.md, timeline/monthly/2016-03.md, people/jane-doe.md). Returns numbered lines.`,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the archive, under timeline/, people/, memory/ or life/' },
        offset: { type: 'integer', minimum: 1, description: 'First line to return (default 1)' },
        lines: { type: 'integer', minimum: 1, maximum: 2000, description: 'How many lines (default 400)' },
      },
      required: ['path'],
    },
  },
];

async function callTool(name, a) {
  if (name === 'search_archive') {
    if (!a.query || typeof a.query !== 'string') throw new Error('query is required');
    const results = await search(index(), a.query, { limit: Math.min(+a.limit || 8, 30), from: a.from, to: a.to, kinds: a.kinds });
    if (!results.length) return 'No matching passages.';
    // a message passage has no line of its own; its file is the day's timeline entry
    const where = r => r.line ? `${r.file}:${r.line}` : r.kind === 'link' ? `a link first seen ${r.date}; that day's entry: ${r.file}` : `full text from the raw export; that day's entry: ${r.file}`;
    return results.map(r => `## ${r.rank}. ${r.title}\n${where(r)}  (matched by ${r.matched})\n\n${r.text}`).join('\n\n') +
      `\n\n(index built ${index().meta.built.slice(0, 10)})`;
  }
  if (name === 'read_archive') {
    const rel = String(a.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const full = path.resolve(DATA, rel);
    const inside = READABLE.some(d => full.startsWith(path.join(DATA, d) + path.sep));
    if (!inside || !full.endsWith('.md')) throw new Error(`can only read .md files under ${READABLE.join('/, ')}/`);
    // a day is read as it reads (lib/days.js): its file with the lines generated for it, which the file alone
    // doesn't hold. The server stays up for hours, so the days are looked over again now and then.
    const day = (rel.match(/^timeline\/daily\/(\d{4}-\d{2}-\d{2})\.md$/) || [])[1];
    // a dossier likewise: its file, then the section generated from the person's tags (lib/tags.js)
    const person = (rel.match(/^people\/([a-z0-9-]+)\.md$/) || [])[1];
    let text = null;
    if (day) {
      const store = require('./lib/store');
      if (Date.now() - daysChecked > 120e3) { store.syncDays({ again: daysChecked > 0 }); daysChecked = Date.now(); }
      text = store.dayText(day);
    } else if (person) text = require('./lib/tags').dossier(person);
    else if (fs.existsSync(full)) text = fs.readFileSync(full, 'utf8');
    if (text == null) throw new Error(`no such file: ${rel}`);
    const all = text.split('\n');
    const start = Math.max(1, +a.offset || 1), count = Math.min(+a.lines || 400, 2000);
    const slice = all.slice(start - 1, start - 1 + count).map((l, i) => `${String(start + i).padStart(5)}\t${l}`).join('\n');
    const more = start - 1 + count < all.length ? `\n(${all.length - (start - 1 + count)} more lines; continue with offset ${start + count})` : '';
    return slice + more;
  }
  throw new Error(`unknown tool: ${name}`);
}

const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(msg) {
  const { id, method, params = {} } = msg;
  const reply = result => id !== undefined && send({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'soul-dox-archive', version: '0.1.0' },
        instructions: `Search and read ${OWNER}'s personal archive. Start with search_archive; cite dates and files; open files with read_archive for context.`,
      });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'tools/call':
      try {
        return reply({ content: [{ type: 'text', text: await callTool(params.name, params.arguments || {}) }] });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: `Error: ${e.message || e}` }], isError: true });
      }
    default:
      if (method && method.startsWith('notifications/')) return;
      return fail(-32601, `method not found: ${method}`);
  }
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
  handle(msg).catch(e => console.error(e));
});
process.stdin.on('end', () => process.exit(0));
