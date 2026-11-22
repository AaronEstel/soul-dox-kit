// Open questions: what an agent wasn't sure of while working on the archive (a label or caption that looks wrong
// from the surrounding context, a name it couldn't place, a date that doesn't add up), kept for the owner to answer
// from the viewer's Questions page, where each one opens on the page it's about.
//
// Stored in <archive>/meta/questions.md, plain markdown so agents can read it. One "## " heading per question:
//
//   ## 20261107-153012-1 · [2019-06-09](timeline/daily/2019-06-09.md)
//   Status: open                      open → answered (from the viewer) → resolved (the agent applied it) | dropped
//   Asked: 2026-11-07 15:30 by claude
//   Batch: 2019-06 rollup             optional: groups the questions from one pass
//   Photo: <Immich asset id>          optional, may repeat
//   Quote: the line on the page it's about (optional; the viewer marks it on the page)
//   Options: yes | no | someone else  optional: one-tap answers
//
//   The question, in markdown.
//
//   Answer (alex, 2026-11-08 10:12):
//   > the answer
//   Applied: what changed and where (claude, 2026-11-09)
'use strict';
const fs = require('fs');
const path = require('path');

const QUESTIONS_REL = 'meta/questions.md';
const HEADER = `# Open questions

Things agents weren't sure of while working on the archive, for the owner to answer from the viewer's **Questions**
page (\`#/questions\`), which opens each one on the page it's about. Agents add them with the kit's
\`scripts/ask.js\` rather than editing this file by hand.

Agents: before working on a period or a dossier, run \`ask.js --list answered\` and apply the answers about it,
then \`ask.js --applied <id> "what changed"\`. A question that no longer matters: \`ask.js --drop <id> "why"\`.
`;
const STATUSES = ['open', 'answered', 'resolved', 'dropped'];
const HEAD_RE = /^## (\d{8}-\d{6}-\d+) · \[([^\]]*)\]\(([^)]+)\)\s*$/;
const FIELD_RE = /^(Status|Asked|Batch|Photo|Quote|Options):\s*(.*)$/;
const ANSWER_RE = /^Answer \(([^,]+), ([^)]+)\):\s*$/;

const file = (root) => path.join(root, QUESTIONS_REL);

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function parse(text) {
  const out = [];
  let q = null, part = 'fields';
  const finish = () => {
    if (!q) return;
    q.text = q.body.join('\n').trim(); delete q.body;
    q.answer = q.answer === null ? null : q.answer.join('\n').trim();
    out.push(q);
  };
  for (const line of text.split('\n')) {
    const m = line.match(HEAD_RE);
    if (m) {
      finish();
      q = { id: m[1], title: m[2], path: m[3], status: 'open', asked: '', by: '', batch: '', photos: [], quote: '', options: [],
        body: [], answer: null, answeredBy: '', answeredAt: '', applied: [] };
      part = 'fields';
      continue;
    }
    if (!q) continue;
    if (part === 'fields') {
      const f = line.match(FIELD_RE);
      if (f) {
        const v = f[2].trim();
        if (f[1] === 'Status') q.status = STATUSES.includes(v.toLowerCase()) ? v.toLowerCase() : 'open';
        else if (f[1] === 'Asked') { const a = v.match(/^(.*?) by (.+)$/); q.asked = a ? a[1] : v; q.by = a ? a[2] : ''; }
        else if (f[1] === 'Batch') q.batch = v;
        else if (f[1] === 'Photo') { if (/^[0-9a-f-]{36}$/.test(v)) q.photos.push(v); }
        else if (f[1] === 'Quote') q.quote = v;
        else if (f[1] === 'Options') q.options = v.split('|').map((s) => s.trim()).filter(Boolean);
        continue;
      }
      part = 'body';
    }
    const a = line.match(ANSWER_RE);
    if (a) { q.answer = []; q.answeredBy = a[1].trim(); q.answeredAt = a[2].trim(); part = 'answer'; continue; }
    const ap = line.match(/^Applied:\s*(.*)$/);
    if (ap) { q.applied.push(ap[1].trim()); part = 'applied'; continue; }
    if (part === 'answer') { if (line.startsWith('>')) q.answer.push(line.replace(/^> ?/, '')); continue; }
    if (part === 'body') q.body.push(line.replace(/^\\/, ''));
  }
  finish();
  return out;
}

// Body lines that would read as structure get a backslash, which parse() strips again.
const guard = (s) => String(s).trim().split('\n').map((l) => (/^(## |Answer \(|Applied:|(Status|Asked|Batch|Photo|Quote|Options):)/.test(l) ? `\\${l}` : l)).join('\n');
const oneLine = (s) => String(s || '').replace(/\s*\n\s*/g, ' ').trim();

function serialize(q) {
  const lines = [`## ${q.id} · [${oneLine(q.title).replace(/[\[\]]/g, '')}](${q.path})`, `Status: ${q.status}`, `Asked: ${q.asked}${q.by ? ` by ${q.by}` : ''}`];
  if (q.batch) lines.push(`Batch: ${oneLine(q.batch)}`);
  for (const p of q.photos || []) lines.push(`Photo: ${p}`);
  if (q.quote) lines.push(`Quote: ${oneLine(q.quote)}`);
  if (q.options && q.options.length) lines.push(`Options: ${q.options.map((o) => oneLine(o).replace(/\|/g, '/')).join(' | ')}`);
  lines.push('', guard(q.text));
  if (q.answer !== null && q.answer !== undefined) lines.push('', `Answer (${q.answeredBy}, ${q.answeredAt}):`, ...String(q.answer).trim().split('\n').map((l) => `> ${l}`));
  for (const a of q.applied || []) lines.push(`Applied: ${oneLine(a)}`);
  return lines.join('\n') + '\n';
}

function load(root) {
  try { return parse(fs.readFileSync(file(root), 'utf8')); } catch { return []; }
}
function save(root, qs) {
  const f = file(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, HEADER + '\n' + qs.map(serialize).join('\n'));
  fs.renameSync(tmp, f);
}

// "d/2019-06-09", "m/2019-06", "y/2019", "p/jane-doe", "doc/memory/x.md", a bare date, or a path in the archive.
function pageRef(ref) {
  const s = String(ref || '').trim().replace(/\\/g, '/');
  let m;
  if ((m = s.match(/^(?:d\/)?(\d{4}-\d{2}-\d{2})$/))) return { path: `timeline/daily/${m[1]}.md`, title: m[1] };
  if ((m = s.match(/^(?:m\/)?(\d{4}-\d{2})$/))) return { path: `timeline/monthly/${m[1]}.md`, title: m[1] };
  if ((m = s.match(/^(?:y\/)?(\d{4})$/))) return { path: `timeline/yearly/${m[1]}.md`, title: m[1] };
  if ((m = s.match(/^p\/([a-z0-9-]+)$/))) return { path: `people/${m[1]}.md`, title: m[1] };
  if ((m = s.match(/^doc\/(.+\.md)$/))) return { path: m[1], title: path.basename(m[1], '.md') };
  if (!/\.md$/.test(s)) return null;
  const rel = s.replace(/^.*?(?=(timeline|people|memory|meta|life)\/)/, '');
  if ((m = rel.match(/^timeline\/(?:daily|monthly|yearly)\/([\d-]+)\.md$/))) return pageRef(m[1]);
  if ((m = rel.match(/^people\/([a-z0-9-]+)\.md$/))) return pageRef(`p/${m[1]}`);
  return pageRef(`doc/${rel}`);
}

// The other way: the viewer's page id for a path in the archive ("timeline/daily/2019-06-09.md" -> "d/2019-06-09").
function pageId(rel) {
  let m;
  if ((m = rel.match(/^timeline\/daily\/(\d{4}-\d{2}-\d{2})\.md$/))) return `d/${m[1]}`;
  if ((m = rel.match(/^timeline\/monthly\/(\d{4}-\d{2})\.md$/))) return `m/${m[1]}`;
  if ((m = rel.match(/^timeline\/yearly\/(\d{4})\.md$/))) return `y/${m[1]}`;
  if ((m = rel.match(/^people\/([a-z0-9-]+)\.md$/))) return `p/${m[1]}`;
  return `doc/${rel}`;
}

// Adds questions ({ text, page, photos?, photo?, quote?, options?, batch?, by? }); returns them with their ids.
function add(root, items) {
  const qs = load(root);
  const base = (() => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; })();
  const taken = new Set(qs.map((q) => q.id));
  let n = 1;
  const added = items.map((it) => {
    const page = pageRef(it.page);
    if (!page) throw new Error(`Not a page: ${it.page}`);
    if (!String(it.text || '').trim()) throw new Error('A question needs text');
    while (taken.has(`${base}-${n}`)) n++;
    const id = `${base}-${n}`; taken.add(id);
    const photos = [...(it.photos || []), ...(it.photo ? [it.photo] : [])].map(String).filter((p) => /^[0-9a-f-]{36}$/.test(p));
    const q = { id, title: it.title || page.title, path: page.path, status: 'open', asked: stamp(), by: it.by || 'claude', batch: it.batch || '',
      photos, quote: it.quote || '', options: Array.isArray(it.options) ? it.options : String(it.options || '').split('|').map((s) => s.trim()).filter(Boolean),
      text: String(it.text).trim(), answer: null, answeredBy: '', answeredAt: '', applied: [] };
    qs.push(q);
    return q;
  });
  save(root, qs);
  return added;
}

function update(root, id, fn) {
  const qs = load(root);
  const q = qs.find((x) => x.id === id);
  if (!q) return null;
  fn(q);
  save(root, qs);
  return q;
}
const answer = (root, id, user, text) => update(root, id, (q) => {
  q.answer = String(text).trim(); q.answeredBy = user; q.answeredAt = stamp(); q.status = 'answered';
});
const setStatus = (root, id, status, note, by) => {
  if (!STATUSES.includes(status)) throw new Error('Bad status');
  return update(root, id, (q) => { q.status = status; if (note) q.applied.push(`${oneLine(note)} (${by || 'claude'}, ${stamp().slice(0, 10)})`); });
};

module.exports = { QUESTIONS_REL, STATUSES, parse, serialize, load, add, answer, setStatus, pageRef, pageId };
