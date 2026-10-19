#!/usr/bin/env node
// Evernote: the .enex exports in _raw/evernote/ (one file per notebook; File → Export Notes in the desktop app).
// Attachments (voice memos, images, PDFs) are written out to _raw/evernote/extracted/<notebook>/ first; a voice
// memo's transcript is included when a "<file>.txt" sits beside it (scripts/transcribe-audio.py writes those).
// Daily timeline lines, by UTC day:
//   **Evernote: <title>**           the day the note was created: its text (the start of it, for long notes),
//                                   its attachments, and the transcripts of its recordings
//   **Evernote: <title> (edited)**  the day it was last changed, when that's another day (and not just the export)
// Notes over 1,500 characters are also written whole to memory/evernote/. Notes an IFTTT applet filled get a
// one-line description instead of their contents.
//
// Usage: node scripts/parse-evernote.js [--extract-only] [--dry]

const fs = require('fs');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');
const { insertDaily } = require('./lib/daily-insert');
const { maskPII } = require('./lib/pii');
const { redactDeadnames } = require('./redact-deadname');

const dry = process.argv.includes('--dry'), extractOnly = process.argv.includes('--extract-only');
const DIR = path.join(RAW, 'evernote'), OUT = path.join(DIR, 'extracted'), MEM = path.join(DATA, 'memory', 'evernote');
const scrub = (s) => redactDeadnames(maskPII(s));
const rel = (p) => `_raw/${path.relative(RAW, p).replace(/\\/g, '/')}`;
const safe = (s) => s.replace(/[\x3c\x3e:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'untitled';
const when = (s) => { const m = (s || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null; };
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '\x3c').replace(/&gt;/g, '\x3e').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');
// ENML (Evernote's XHTML) -> text; to-do boxes become [ ] and [x]
const TAG = /\x3c[^\x3e]+\x3e/g;
const enml = (x) => decode(x.replace(/\x3cbr\s*\/?\x3e|\x3c\/(div|p|li|h\d|tr)\x3e/gi, '\n').replace(/\x3cen-todo checked="true"[^\x3e]*\x3e/g, '[x] ').replace(/\x3cen-todo[^\x3e]*\x3e/g, '[ ] ').replace(TAG, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const kindOf = (mime) => (/^audio\//.test(mime) ? 'recording' : /^image\//.test(mime) ? 'image' : /pdf/.test(mime) ? 'PDF' : 'file');
const plural = (n, w) => (n === 1 ? `1 ${w}` : `${n} ${w}s`);
const oneLine = (s, max) => { const t = s.replace(/\s*\n+\s*/g, '; ').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, '')}…` : t; };
const tagText = (n, t) => (n.match(new RegExp(`\\x3c${t}(?:\\s[^\\x3e]*)?\\x3e([\\s\\S]*?)\\x3c/${t}\\x3e`)) || [])[1];
const CONTENT = /\x3ccontent\x3e\s*\x3c!\[CDATA\[([\s\S]*?)\]\]\x3e\s*\x3c\/content\x3e/;

if (!fs.existsSync(DIR)) { console.log(`no Evernote exports in ${DIR}`); process.exit(0); }
const byDay = {};
const add = (ms, line) => (byDay[day(ms)] ||= []).push({ ms, line: scrub(line) });
let notes = 0, files = 0, memos = 0;

for (const f of fs.readdirSync(DIR).filter((f) => f.endsWith('.enex'))) {
  const notebook = f.replace(/\s*\(\d+ notes?\)\.enex$/i, '').replace(/\.enex$/i, '');
  const exportedAt = fs.statSync(path.join(DIR, f)).mtimeMs;
  const xml = fs.readFileSync(path.join(DIR, f), 'utf8');
  const src = ` — *Source: ${rel(path.join(DIR, f))}*`;
  for (const n of xml.match(/\x3cnote\x3e[\s\S]*?\x3c\/note\x3e/g) || []) {
    const title = decode(tagText(n, 'title') || 'Untitled Note').trim();
    const created = when(tagText(n, 'created')), updated = when(tagText(n, 'updated'));
    const tags = (n.match(/\x3ctag\x3e[^\x3c]+\x3c\/tag\x3e/g) || []).map((t) => decode(t.replace(TAG, '')));
    const text = enml((n.match(CONTENT) || [])[1] || '');
    // attachments: written out once, named after the note
    const attached = [];
    for (const r of n.match(/\x3cresource\x3e[\s\S]*?\x3c\/resource\x3e/g) || []) {
      const mime = tagText(r, 'mime') || 'application/octet-stream';
      const name = safe(decode(tagText(r, 'file-name') || `${kindOf(mime)}.${mime.split('/')[1] || 'bin'}`));
      const file = path.join(OUT, safe(notebook), `${safe(title)} - ${name}`);
      if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from((tagText(r, 'data') || '').replace(/\s+/g, ''), 'base64'));
        files++;
      }
      const transcript = fs.existsSync(`${file}.txt`) ? fs.readFileSync(`${file}.txt`, 'utf8').trim() : null;
      attached.push({ kind: kindOf(mime), file, transcript });
    }
    if (extractOnly || !created) continue;
    notes++;
    const where = ` (${notebook})`;
    const counts = Object.entries(attached.reduce((a, x) => ((a[x.kind] = (a[x.kind] || 0) + 1), a), {})).map(([k, c]) => plural(c, k)).join(', ');
    let body;
    if (tags.some((t) => /^ifttt$/i.test(t))) {
      body = `a note an IFTTT applet kept adding to${tags.length > 1 ? ` (tagged ${tags.filter((t) => !/^ifttt$/i.test(t)).join(', ')})` : ''}, ${text.length.toLocaleString('en-US')} characters by its last update${updated ? ` on ${day(updated)}` : ''}`;
    } else {
      body = [text && oneLine(text, 600), counts && (text ? `with ${counts}` : counts)].filter(Boolean).join('; ') || 'empty';
      for (const a of attached.filter((a) => a.transcript)) { body += `. Recording: "${oneLine(a.transcript, 600)}"`; memos++; }
      if (text.length > 1500) {
        const out = path.join(MEM, `${day(created)}-${safe(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.md`);
        if (!dry) { fs.mkdirSync(MEM, { recursive: true }); fs.writeFileSync(out, scrub(`# ${title}\n\nEvernote note, ${notebook}; created ${day(created)}${updated ? `, last edited ${day(updated)}` : ''}.\n\n${text}\n`)); }
        body += ` (full text in memory/evernote/${path.basename(out)})`;
      }
    }
    add(created, `- [${hhmm(created)}] **Evernote: ${title}**${where}: ${body}${src}`);
    // the last edit, unless it's the same day or the export itself touched it
    if (updated && day(updated) !== day(created) && updated < exportedAt - 3 * 864e5) {
      add(updated, `- [${hhmm(updated)}] **Evernote: ${title} (edited)**${where}: last edited, ${Math.round((updated - created) / 864e5).toLocaleString('en-US')} days after it was begun on ${day(created)}${src}`);
    }
  }
}
if (extractOnly) { console.log(`${files} attachments written to ${rel(OUT)}/`); process.exit(0); }
const r = insertDaily(byDay, { dry });
if (dry) for (const [d, xs] of Object.entries(byDay).sort()) for (const x of xs) console.log(d, x.line.slice(0, 300));
console.log(`${notes} notes (${memos} recordings with transcripts), ${files} attachments written; ${r.added} lines added (${r.created} new day files)${dry ? ' [dry run]' : ''}`);
