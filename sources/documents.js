// Old documents (config.documents: folders of .doc, .docx, .rtf, .odt, .pdf and .txt files under _raw/), from the
// history they keep about themselves (lib/documents.js). The dump has each one's text on the day of its last save,
// a line on the day it was begun, and its dated comments and tracked changes. Timeline:
//   **Document created: name**   the day it was begun, when that's not the day of its last save (not for PDFs,
//                                whose creation time is the publisher's); left out when that day already mentions it
//   **Document saved: name**     the day of its last save, unless the timeline cites the file (or its folder)
//                                anywhere, or the journals reader covers it
//   **Document comments: name**  comments left in it, a line per day, with their text
//   **Document edits: name**     tracked insertions and deletions, a line per day

const { loadDocuments } = require('../scripts/lib/documents');

const FORMAT = { doc: 'Word document', docx: 'Word document', rtf: 'RTF document', odt: 'OpenDocument text', pdf: 'PDF', txt: 'text file' };
const num = (n) => n.toLocaleString('en-US');
const hours = (m) => `${m >= 90 ? `about ${num(Math.round(m / 60))} hours` : `${m} minutes`} of editing`;
const preview = (t) => { const s = t.replace(/\s+/g, ' ').trim(); return s.length > 140 ? `${s.slice(0, 140).replace(/\s+\S*$/, '')}…` : s; };
const quote = (s) => `"${s.replace(/\s+/g, ' ').trim().slice(0, 160)}"`;
const CAP = 20000;

module.exports = {
  id: 'documents',
  name: 'Old documents',
  describe: 'folders of old documents under _raw/, listed in config.documents',
  folder: (ctx) => (ctx.config.documents || []).map((d) => d.dir),
  detect: (ctx) => (ctx.config.documents || []).length > 0,
  dedupe: 'label',
  dump: 'posts',
  maskDump: true,

  *read(ctx) {
    const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: ctx.config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const day = (ms) => localDay.format(new Date(ms));
    const pretty = new Intl.DateTimeFormat('en-US', { timeZone: ctx.config.timezone, year: 'numeric', month: 'short', day: 'numeric' });
    const when = (ms) => pretty.format(new Date(ms));
    const begunDay = (d) => day(d.started || d.fileSaved);
    const stems = new Set();
    // oldest first; of two begun together, the one last saved earlier is the original
    for (const doc of loadDocuments(ctx.RAW).sort((a, b) => begunDay(a).localeCompare(begunDay(b)) || a.fileSaved - b.fileSaved)) {
      const ref = { file: `_raw/${doc.rel}` };
      const where = doc.folder ? ` (${doc.folder})` : '';
      const counts = [doc.revisions > 1 && `${num(doc.revisions)} saves`, doc.editMinutes && hours(doc.editMinutes), doc.words && `${num(doc.words)} words`].filter(Boolean);
      const short = doc.rel.split('/').slice(-3).join('/');
      const facts = [doc.started && `begun ${day(doc.started)}`, `last saved ${day(doc.fileSaved)}`, doc.revisions > 1 && `${doc.revisions} saves`, doc.editMinutes && `${doc.editMinutes} min of editing`, doc.words && `${doc.words} words`].filter(Boolean).join(', ');
      const base = { rel: doc.rel, name: doc.name };

      const begun = doc.started && day(doc.started) !== day(doc.fileSaved);
      if (begun) {
        const key = `${doc.folder}/${doc.name.replace(/\.[^.]+$/, '').toLowerCase()}|${day(doc.started)}`;   // a .docx saved from a same-named .rtf keeps its creation time
        const first = !stems.has(key);
        stems.add(key);
        yield {
          id: `${doc.rel}:begun`, kind: 'begun', time: doc.started,
          thread: `Document "${short}" begun (${facts.replace(/^begun [\d-]+, /, '')}; its text is on that day)`, text: '',
          data: { ...base, line: first && { label: `Document created: ${doc.name}`, after: where, text: `${FORMAT[doc.format]}, last saved ${when(doc.fileSaved)}${counts.length ? ` (${counts.join(', ')})` : ''}. Time from ${doc.started === doc.created ? "the document's own properties" : 'the file system'}` } },
          ref,
        };
      }
      yield {
        id: `${doc.rel}:saved`, kind: 'saved', time: doc.fileSaved,
        thread: `Document "${short}" saved (${facts})`, text: `\n${doc.text.length > CAP ? `${doc.text.slice(0, CAP)}\n…[${doc.text.length - CAP} more characters in _raw/${doc.rel}]` : doc.text}`,
        shadowed: Boolean(doc.journal),   // the journals reader prints these
        data: { ...base, line: !doc.journal && !doc.quiet && { label: `Document saved: ${doc.name}`, after: where, text: `${FORMAT[doc.format]}${begun ? `, begun ${when(doc.started)}` : ''}${counts.length ? `; ${counts.join(', ')}` : ''}: ${quote(preview(doc.text))}` } },
        ref,
      };
      const authors = new Set(doc.changes.map((c) => c.author).filter(Boolean));
      for (const [i, c] of doc.changes.entries()) {
        if (!c.ms) continue;
        yield {
          id: `${doc.rel}:change:${i}`, kind: c.type === 'comment' ? 'comment' : 'edit', time: c.ms,
          thread: `${c.type === 'comment' ? 'Comment' : c.type === 'insert' ? 'Tracked insertion' : 'Tracked deletion'} in "${short}"`, text: c.text,
          data: { ...base, where, item: `${c.type === 'delete' ? 'deleted ' : c.type === 'insert' ? 'inserted ' : ''}${quote(c.text)}${authors.size > 1 && c.author ? ` (${c.author})` : ''}` },
          ref,
        };
      }
    }
  },

  lines(records) {
    const out = [];
    for (const r of records.filter((r) => (r.kind === 'begun' || r.kind === 'saved') && r.data.line)) {
      out.push({ time: r.time, ...r.data.line, ref: r.ref, data: { kind: r.kind, rel: r.data.rel, name: r.data.name } });
    }
    // comments and tracked changes: a line per document per kind per day
    const groups = new Map();
    for (const r of records.filter((r) => r.kind === 'comment' || r.kind === 'edit')) {
      const k = `${r.data.rel}|${r.kind}`;
      (groups.get(k) || groups.set(k, []).get(k)).push(r);
    }
    for (const cs of groups.values()) {
      cs.sort((a, b) => a.time - b.time);
      out.push({ time: cs[0].time, label: `Document ${cs[0].kind === 'comment' ? 'comments' : 'edits'}: ${cs[0].data.name}`, aside: `${cs.length}`, text: cs.map((c) => c.data.item).join('; '), ref: cs[0].ref });
    }
    return out;
  },

  // a document's lines are left out where the timeline already has it: its save anywhere it's cited, its start
  // on a day that already mentions it
  present(l, { day, read, cited }) {
    if (!l.data) return false;
    if (l.data.kind === 'saved') return cited(l.data.rel);
    return read(day).includes(l.data.rel) || read(day).includes(`**Document saved: ${l.data.name}**`);
  },
};
