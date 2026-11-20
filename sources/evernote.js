// Evernote: the .enex exports in _raw/evernote/ (one per notebook; File → Export Notes in the desktop app).
// One record per note. Its attachments (voice memos, images, PDFs) are written out to
// _raw/evernote/extracted/<notebook>/ by a real run (finish), where they're transcribed and captioned like any
// other media. Timeline, by UTC day:
//   **Evernote: <title>**           the day it was made: its text (the start, for long notes), its attachments, and
//                                   the transcripts of its recordings
//   **Evernote: <title> (edited)**  the day it was last changed, when that's another day (and not just the export)
// Notes over 1,500 characters are also written whole to memory/evernote/. Notes an IFTTT applet filled get a
// one-line description instead of their contents.

const fs = require('fs');
const path = require('path');
const { localStamp } = require('../scripts/lib/local-time');

const DAY = 864e5;
const safe = (s) => s.replace(/[\x3c\x3e:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'untitled';
const when = (s) => { const m = (s || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null; };
const day = (ms) => localStamp(ms).day;
const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '\x3c').replace(/&gt;/g, '\x3e').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');
const TAG = /\x3c[^\x3e]+\x3e/g;
// ENML (Evernote's XHTML) -> text; to-do boxes become [ ] and [x]
const enml = (x) => decode(x.replace(/\x3cbr\s*\/?\x3e|\x3c\/(div|p|li|h\d|tr)\x3e/gi, '\n').replace(/\x3cen-todo checked="true"[^\x3e]*\x3e/g, '[x] ').replace(/\x3cen-todo[^\x3e]*\x3e/g, '[ ] ').replace(TAG, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const kindOf = (mime) => (/^audio\//.test(mime) ? 'recording' : /^image\//.test(mime) ? 'image' : /pdf/.test(mime) ? 'PDF' : 'file');
const TYPE = { recording: 'voice', image: 'photo', PDF: 'file', file: 'file' };
const plural = (n, w) => (n === 1 ? `1 ${w}` : `${n} ${w}s`);
const oneLine = (s, max) => { const t = s.replace(/\s*\n+\s*/g, '; ').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, '')}…` : t; };
const tagText = (n, t) => (n.match(new RegExp(`\\x3c${t}(?:\\s[^\\x3e]*)?\\x3e([\\s\\S]*?)\\x3c/${t}\\x3e`)) || [])[1];
const CONTENT = /\x3ccontent\x3e\s*\x3c!\[CDATA\[([\s\S]*?)\]\]\x3e\s*\x3c\/content\x3e/;
const memoryName = (created, title) => `${day(created)}-${safe(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.md`;

module.exports = {
  id: 'evernote',
  name: 'Evernote',
  describe: 'Evernote desktop → select a notebook → File → Export Notes (.enex); save into _raw/evernote/',
  folder: 'evernote',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'evernote')),
  dedupe: 'label',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: { note: 'posts' },

  *read(ctx) {
    const DIR = path.join(ctx.RAW, 'evernote'), OUT = path.join(DIR, 'extracted');
    for (const f of fs.readdirSync(DIR).filter((f) => f.endsWith('.enex'))) {
      const notebook = f.replace(/\s*\(\d+ notes?\)\.enex$/i, '').replace(/\.enex$/i, '');
      const exportedAt = fs.statSync(path.join(DIR, f)).mtimeMs;
      for (const [i, n] of (fs.readFileSync(path.join(DIR, f), 'utf8').match(/\x3cnote\x3e[\s\S]*?\x3c\/note\x3e/g) || []).entries()) {
        const title = decode(tagText(n, 'title') || 'Untitled Note').trim();
        const created = when(tagText(n, 'created')), updated = when(tagText(n, 'updated'));
        if (!created) continue;
        const tags = (n.match(/\x3ctag\x3e[^\x3c]+\x3c\/tag\x3e/g) || []).map((t) => decode(t.replace(TAG, '')));
        const attached = (n.match(/\x3cresource\x3e[\s\S]*?\x3c\/resource\x3e/g) || []).map((r) => {
          const mime = tagText(r, 'mime') || 'application/octet-stream';
          const name = safe(decode(tagText(r, 'file-name') || `${kindOf(mime)}.${mime.split('/')[1] || 'bin'}`));
          return { kind: kindOf(mime), file: path.join(OUT, safe(notebook), `${safe(title)} - ${name}`), data: tagText(r, 'data') || '' };
        });
        yield {
          id: `${f}:${i}`, kind: 'note', time: created,
          thread: `Evernote note "${title}" (${notebook})`, text: `\n${enml((n.match(CONTENT) || [])[1] || '')}`,
          attachments: attached.map((a) => ({ type: TYPE[a.kind], path: a.file })),
          data: { title, notebook, created, updated, exportedAt, tags, kinds: attached.map((a) => a.kind), blobs: attached },
          ref: { file: ctx.rel(path.join(DIR, f)) },
        };
        // the last edit, unless it's the same day or the export itself touched it
        if (updated && day(updated) !== day(created) && updated < exportedAt - 3 * DAY) {
          yield { id: `${f}:${i}:edited`, kind: 'edit', time: updated, data: { title, notebook, created }, ref: { file: ctx.rel(path.join(DIR, f)) } };
        }
      }
    }
  },

  lines(records) {
    const out = [];
    for (const r of records) {
      if (r.kind === 'edit') {
        out.push({ time: r.time, label: `Evernote: ${r.data.title} (edited)`, after: ` (${r.data.notebook})`, text: `last edited, ${Math.round((r.time - r.data.created) / DAY).toLocaleString('en-US')} days after it was begun on ${day(r.data.created)}`, ref: r.ref });
        continue;
      }
      const { title, notebook, created, updated, tags, kinds } = r.data;
      const text = r.text.slice(1);
      const where = ` (${notebook})`;
      {
        const counts = Object.entries(kinds.reduce((a, k) => ((a[k] = (a[k] || 0) + 1), a), {})).map(([k, c]) => plural(c, k)).join(', ');
        let body;
        if (tags.some((t) => /^ifttt$/i.test(t))) {
          body = `a note an IFTTT applet kept adding to${tags.length > 1 ? ` (tagged ${tags.filter((t) => !/^ifttt$/i.test(t)).join(', ')})` : ''}, ${text.length.toLocaleString('en-US')} characters by its last update${updated ? ` on ${day(updated)}` : ''}`;
        } else {
          body = [text && oneLine(text, 600), counts && (text ? `with ${counts}` : counts)].filter(Boolean).join('; ') || 'empty';
          for (const a of r.attachments) {
            const t = a.path && fs.existsSync(`${a.path}.txt`) ? fs.readFileSync(`${a.path}.txt`, 'utf8').trim() : null;
            if (t) body += `. Recording: "${oneLine(t, 600)}"`;
          }
          if (text.length > 1500) body += ` (full text in memory/evernote/${memoryName(created, title)})`;
        }
        out.push({ time: created, label: `Evernote: ${title}`, after: where, text: body, ref: r.ref });
      }
    }
    return out;
  },

  finish(records, ctx) {
    let files = 0, notes = 0;
    for (const r of records) {
      if (r.kind !== 'note') continue;
      for (const a of r.data.blobs) {
        if (fs.existsSync(a.file)) continue;
        fs.mkdirSync(path.dirname(a.file), { recursive: true });
        fs.writeFileSync(a.file, Buffer.from(a.data.replace(/\s+/g, ''), 'base64'));
        files++;
      }
      const text = r.text.slice(1);
      if (text.length > 1500 && !r.data.tags.some((t) => /^ifttt$/i.test(t))) {
        const out = path.join(ctx.DATA, 'memory', 'evernote', memoryName(r.data.created, r.data.title));
        if (!fs.existsSync(out)) {
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, ctx.scrub(`# ${r.data.title}\n\nEvernote note, ${r.data.notebook}; created ${day(r.data.created)}${r.data.updated ? `, last edited ${day(r.data.updated)}` : ''}.\n\n${text}\n`));
          notes++;
        }
      }
    }
    return files || notes ? `${files} attachments written to _raw/evernote/extracted/, ${notes} notes to memory/evernote/` : null;
  },
};
