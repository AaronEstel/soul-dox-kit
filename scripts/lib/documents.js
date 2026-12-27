// Reads old documents for the timeline and source-dump.js: Word 97–2003 (.doc), Word 2007+ (.docx), RTF (also
// when saved with a .doc name), OpenDocument (.odt), PDF and plain text. Returns the text and what the document
// says about its own history: when it was created and last saved, how many times it was saved, the minutes
// spent editing, tracked changes and comments with their dates. No dependencies; PDF text and dates come from
// poppler's pdftotext and pdfinfo when they're on the PATH (Git for Windows ships both).
//
// readDocument(file) -> {
//   format       'doc' | 'docx' | 'rtf' | 'odt' | 'pdf' | 'txt' | null (not a document this reads)
//   text         plain text ('' when it can't be read, e.g. an encrypted file)
//   created      ms UTC, from the document's own properties (null when it has none)
//   saved        ms UTC, ditto
//   fileCreated  ms UTC, the file system's creation time, only when a copy kept it (earlier than the save time)
//   fileSaved    ms UTC, the file's modified time
//   revisions    times saved, as the editor counted them    editMinutes  total editing time
//   words, pages as the editor counted them                 app          the program that wrote it, if stated
//   changes      [{ type: 'insert' | 'delete' | 'comment', ms, author, text }]  tracked changes and comments (docx)
// }

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const config = require('./config');

const CP1252 = new TextDecoder('windows-1252');

// A wall-clock time in config.timezone (RTF and OpenDocument store local times without an offset) -> ms UTC
const ZONE = new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function localToUtc(y, mo, d, h = 0, mi = 0, s = 0) {
  const want = Date.UTC(y, mo, d, h, mi, s);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(ZONE.formatToParts(new Date(guess)).map(x => [x.type, x.value]));
    guess += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  }
  return guess;
}
// ISO-like date with or without an offset (no offset = local time)
function isoMs(s) {
  if (!s) return null;
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/);
  if (!m) return null;
  if (m[7]) return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}${m[7] === 'Z' ? 'Z' : m[7].length === 3 ? `${m[7]}:00` : m[7].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')}`);
  return localToUtc(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}
const plausible = ms => (ms && ms > Date.UTC(1980, 0, 1) && ms < Date.now() + 86400000 ? ms : null);
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');
const tidy = s => s.replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// ── OLE2 compound files (Word 97–2003) ──
function compoundFile(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xE011CFD0) return null;
  const size = 1 << buf.readUInt16LE(0x1E), miniSize = 1 << buf.readUInt16LE(0x20);
  const sector = n => buf.subarray((n + 1) * size, (n + 2) * size);
  const difat = [];
  for (let i = 0; i < 109; i++) { const s = buf.readInt32LE(0x4C + i * 4); if (s >= 0) difat.push(s); }
  for (let ds = buf.readInt32LE(0x44), left = buf.readUInt32LE(0x48); ds >= 0 && left > 0; left--) {
    const sec = sector(ds);
    if (sec.length < size) break;
    for (let i = 0; i < size / 4 - 1; i++) { const s = sec.readInt32LE(i * 4); if (s >= 0) difat.push(s); }
    ds = sec.readInt32LE(size - 4);
  }
  const fat = [];
  for (const s of difat) { const sec = sector(s); for (let i = 0; i + 4 <= sec.length; i += 4) fat.push(sec.readInt32LE(i)); }
  const chain = (start, table) => { const out = []; for (let s = start; s >= 0 && s < table.length && out.length <= table.length; s = table[s]) out.push(s); return out; };
  const read = start => Buffer.concat(chain(start, fat).map(sector));
  const dir = read(buf.readInt32LE(0x30));
  const entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const type = dir[o + 66];
    if (!type) continue;
    entries.push({ name: dir.toString('utf16le', o, o + Math.max(0, dir.readUInt16LE(o + 64) - 2)), type, start: dir.readInt32LE(o + 116), size: dir.readUInt32LE(o + 120) });
  }
  const root = entries.find(e => e.type === 5);
  const miniFat = [];
  if (buf.readInt32LE(0x3C) >= 0) { const b = read(buf.readInt32LE(0x3C)); for (let i = 0; i + 4 <= b.length; i += 4) miniFat.push(b.readInt32LE(i)); }
  const mini = root && root.start >= 0 ? read(root.start) : Buffer.alloc(0);
  const cutoff = buf.readUInt32LE(0x38);
  return name => {
    const e = entries.find(x => x.type === 2 && x.name === name);
    if (!e) return null;
    if (e.size < cutoff) return Buffer.concat(chain(e.start, miniFat).map(s => mini.subarray(s * miniSize, (s + 1) * miniSize))).subarray(0, e.size);
    return read(e.start).subarray(0, e.size);
  };
}

// Word's control characters -> text: field codes dropped (their results kept), paragraph and cell marks
function wordChars(raw) {
  let out = '', depth = 0;
  const inCode = [];   // per open field: still in its code part?
  for (const ch of raw) {
    const c = ch.charCodeAt(0);
    if (c === 0x13) { inCode.push(true); depth++; continue; }
    if (c === 0x14) { if (depth) inCode[depth - 1] = false; continue; }
    if (c === 0x15) { if (depth) { inCode.pop(); depth--; } continue; }
    if (inCode.some(Boolean)) continue;
    out += c === 0x0D || c === 0x0B || c === 0x0C ? '\n' : c === 0x07 ? '\t' : c === 0x1E ? '-' : c < 0x20 && c !== 0x09 ? '' : ch;
  }
  return out;
}

function wordText(stream) {
  const wd = stream('WordDocument');
  if (!wd || wd.length < 0x200 || wd.readUInt16LE(0) !== 0xA5EC) return '';
  const nFib = wd.readUInt16LE(2), flags = wd.readUInt16LE(0x0A);
  if (flags & 0x0100) return '';   // encrypted
  if (nFib < 101) return wordChars(CP1252.decode(wd.subarray(wd.readUInt32LE(0x18), wd.readUInt32LE(0x1C))));   // Word 6/95, unfragmented
  const table = stream(flags & 0x0200 ? '1Table' : '0Table');
  if (!table) return '';
  let o = 32;
  o += 2 + wd.readUInt16LE(o) * 2;                      // fibRgW
  const lw = o + 2;
  o += 2 + wd.readUInt16LE(o) * 4;                      // fibRgLw
  const ccpText = wd.readInt32LE(lw + 12);
  const blob = o + 2;
  const fcClx = wd.readUInt32LE(blob + 33 * 8), lcbClx = wd.readUInt32LE(blob + 33 * 8 + 4);
  const clx = table.subarray(fcClx, fcClx + lcbClx);
  let p = 0;
  while (p < clx.length && clx[p] === 1) p += 3 + clx.readUInt16LE(p + 1);
  if (clx[p] !== 2) return '';
  const lcb = clx.readUInt32LE(p + 1), plc = clx.subarray(p + 5, p + 5 + lcb), n = (lcb - 4) / 12;
  let text = '';
  for (let i = 0; i < n && text.length < ccpText; i++) {
    const len = plc.readUInt32LE((i + 1) * 4) - plc.readUInt32LE(i * 4);
    const fcRaw = plc.readUInt32LE((n + 1) * 4 + i * 8 + 2);
    const fc = fcRaw & 0x3FFFFFFF;
    text += fcRaw & 0x40000000 ? CP1252.decode(wd.subarray(fc / 2, fc / 2 + len)) : wd.toString('utf16le', fc, fc + len * 2);
  }
  return wordChars(text.slice(0, ccpText));
}

// "\x05SummaryInformation": created, saved, revisions, editing time, counts
function summaryInfo(buf) {
  if (!buf || buf.length < 48) return {};
  const off = buf.readUInt32LE(44), props = {};
  try {
    for (let i = 0, n = buf.readUInt32LE(off + 4); i < n; i++) {
      const id = buf.readUInt32LE(off + 8 + i * 8), po = off + buf.readUInt32LE(off + 12 + i * 8), type = buf.readUInt32LE(po);
      if (type === 64) props[id] = buf.readBigUInt64LE(po + 4);
      else if (type === 3) props[id] = buf.readInt32LE(po + 4);
      else if (type === 30) props[id] = buf.toString('latin1', po + 8, po + 8 + buf.readUInt32LE(po + 4)).replace(/\0+$/, '');
    }
  } catch { /* a truncated property set: keep what was read */ }
  const ft = v => (typeof v === 'bigint' ? plausible(Number(v / 10000n) - 11644473600000) : null);
  return {
    created: ft(props[12]), saved: ft(props[13]),
    editMinutes: typeof props[10] === 'bigint' ? Number(props[10] / 600000000n) || null : null,
    revisions: parseInt(props[9], 10) || null, words: props[15] || null, pages: props[14] || null, app: props[18] || null,
  };
}

// ── RTF ──
const RTF_SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'listtable', 'listoverridetable', 'rsidtbl',
  'latentstyles', 'themedata', 'colorschememapping', 'datastore', 'xmlnstbl', 'generator', 'revtbl', 'fldinst', 'filetbl', 'pgdsctbl',
  'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf', 'mmathPr', 'listpicture', 'bkmkstart', 'bkmkend']);
const RTF_CHARS = { emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•', emspace: ' ', enspace: ' ', qmspace: ' ' };

function rtfText(src) {
  let out = '', depth = 0, skipAt = -1, uc = 1, owe = 0, fresh = false, bytes = [];
  const ucs = [];
  const emit = s => { if (bytes.length) { out += CP1252.decode(Uint8Array.from(bytes)); bytes = []; } out += s; };
  const re = /\\([a-z]{1,32})(-?\d{1,10})? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|([^\\{}\r\n]+)|[\r\n]+/gi;
  let m;
  while ((m = re.exec(src))) {
    if (m[5] === '{') { emit(''); ucs.push(uc); depth++; fresh = true; continue; }
    if (m[5] === '}') { emit(''); depth--; uc = ucs.pop() ?? 1; if (skipAt >= 0 && depth < skipAt) skipAt = -1; fresh = false; continue; }
    const atStart = fresh;
    fresh = false;
    if (skipAt >= 0) continue;
    if (m[4] === '*' && atStart) { skipAt = depth; continue; }
    if (m[1]) {
      const w = m[1];
      if (atStart && RTF_SKIP.has(w)) { skipAt = depth; continue; }
      if (w === 'par' || w === 'line' || w === 'sect' || w === 'page' || w === 'row') emit('\n');
      else if (w === 'tab' || w === 'cell') emit('\t');
      else if (w === 'uc') uc = +m[2] || 0;
      else if (w === 'u') { let c = +m[2]; if (c < 0) c += 65536; emit(String.fromCharCode(c)); owe = uc; }
      else if (RTF_CHARS[w]) emit(RTF_CHARS[w]);
      continue;
    }
    if (m[3]) { if (owe > 0) owe--; else bytes.push(parseInt(m[3], 16)); continue; }
    if (m[4]) { if (m[4] === '~') emit(' '); else if (m[4] === '_') emit('-'); else if ('\\{}'.includes(m[4])) emit(m[4]); else if (m[4] === '\n' || m[4] === '\r') emit('\n'); continue; }
    if (m[6]) { let t = m[6]; if (owe > 0) { const k = Math.min(owe, t.length); t = t.slice(k); owe -= k; } emit(t); }
  }
  emit('');
  return out;
}

function rtfInfo(src) {
  const time = name => {
    const m = src.match(new RegExp(`\\\\${name}((?:\\\\(?:yr|mo|dy|hr|min|sec)\\d+)+)`));
    if (!m) return null;
    const v = {};
    for (const [, k, n] of m[1].matchAll(/\\([a-z]+)(\d+)/g)) v[k] = +n;
    return v.yr ? plausible(localToUtc(v.yr, (v.mo || 1) - 1, v.dy || 1, v.hr || 0, v.min || 0, v.sec || 0)) : null;
  };
  const num = name => { const m = src.match(new RegExp(`\\\\${name}(\\d+)`)); return m ? +m[1] : null; };
  return { created: time('creatim'), saved: time('revtim'), revisions: num('version'), editMinutes: num('edmins'), words: num('nofwords'), pages: num('nofpages') };
}

// ── ZIP containers (.docx, .odt) ──
function zipReader(buf) {
  let e = buf.length - 22;
  const stop = Math.max(0, buf.length - 65557);
  while (e >= stop && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < stop) return null;
  const files = new Map();
  for (let i = 0, n = buf.readUInt16LE(e + 10), o = buf.readUInt32LE(e + 16); i < n && o + 46 <= buf.length && buf.readUInt32LE(o) === 0x02014b50; i++) {
    const nl = buf.readUInt16LE(o + 28);
    files.set(buf.toString('utf8', o + 46, o + 46 + nl), { method: buf.readUInt16LE(o + 10), size: buf.readUInt32LE(o + 20), at: buf.readUInt32LE(o + 42) });
    o += 46 + nl + buf.readUInt16LE(o + 30) + buf.readUInt16LE(o + 32);
  }
  return name => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.at + 30 + buf.readUInt16LE(f.at + 26) + buf.readUInt16LE(f.at + 28);
    const data = buf.subarray(start, start + f.size);
    try { return (f.method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8'); } catch { return null; }
  };
}
const tag = (xml, name) => { const m = xml && xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`)); return m ? unxml(m[1]).trim() : null; };

function docxText(xml) {
  let out = '';
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<w:cr\/>|<\/w:p>/g)) {
    if (m[1] !== undefined) out += m[1];
    else out += m[0] === '</w:p>' || m[0].startsWith('<w:br') || m[0] === '<w:cr/>' ? '\n' : '\t';
  }
  return unxml(out);
}
// Tracked insertions and deletions, and comments, each with its date
function docxChanges(doc, comments) {
  const out = [];
  const textOf = x => unxml((x.match(/<w:(?:t|delText)(?:\s[^>]*)?>[^<]*<\/w:(?:t|delText)>/g) || []).map(t => t.replace(/<[^>]+>/g, '')).join('')).trim();
  for (const m of doc.matchAll(/<w:(ins|del)\b([^>]*)>([\s\S]*?)<\/w:\1>/g)) {
    const date = (m[2].match(/w:date="([^"]+)"/) || [])[1], author = (m[2].match(/w:author="([^"]+)"/) || [])[1];
    const text = textOf(m[3]);
    if (text) out.push({ type: m[1] === 'ins' ? 'insert' : 'delete', ms: plausible(isoMs(date)), author: author ? unxml(author) : null, text });
  }
  for (const m of (comments || '').matchAll(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g)) {
    const date = (m[1].match(/w:date="([^"]+)"/) || [])[1], author = (m[1].match(/w:author="([^"]+)"/) || [])[1];
    out.push({ type: 'comment', ms: plausible(isoMs(date)), author: author ? unxml(author) : null, text: textOf(m[2]) });
  }
  return out;
}

function odtText(xml) {
  return unxml(xml
    .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_, n) => ' '.repeat(+n || 1))
    .replace(/<text:tab\s*\/>/g, '\t').replace(/<text:line-break\s*\/>/g, '\n')
    .replace(/<\/text:(?:p|h)>/g, '\n').replace(/<[^>]+>/g, ''));
}
const isoMinutes = d => { const m = (d || '').match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/); return m ? Math.round((+(m[1] || 0)) * 1440 + (+(m[2] || 0)) * 60 + (+(m[3] || 0)) + (+(m[4] || 0)) / 60) || null : null; };

// ── PDF ──
// pdftotext and pdfinfo (poppler). On Windows they often exist only in Git's own folder, which is on the PATH
// inside Git Bash and nowhere else, so a scheduled run wouldn't find what an interactive one does: look there too.
const TOOL_DIRS = process.platform === 'win32'
  ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean).map((d) => path.join(d, 'Git', 'mingw64', 'bin')).filter((d) => fs.existsSync(d))
  : [];
function tool(cmd, args) {
  for (const exe of [cmd, ...TOOL_DIRS.map((d) => path.join(d, `${cmd}.exe`)).filter((f) => fs.existsSync(f))]) {
    try { return execFileSync(exe, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28, timeout: 60000 }); } catch { /* not there, or it failed: try the next */ }
  }
  return null;
}
function pdfDate(s) {
  const m = (s || '').match(/(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*(Z|[+-]\d{2}'?\d{2}'?)?/);
  if (!m) return null;
  const [y, mo = '01', d = '01', h = '00', mi = '00', se = '00'] = m.slice(1, 7).map(x => x || undefined);
  if (!m[7]) return localToUtc(+y, +mo - 1, +d, +h, +mi, +se);
  const z = m[7] === 'Z' ? 'Z' : m[7].replace(/'/g, '').replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
  return Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${se}${z}`);
}
function readPdf(file, buf) {
  const out = { text: '', created: null, saved: null, pages: null, app: null };
  const info = tool('pdfinfo', ['-isodates', file]);
  if (info) {
    const field = k => (info.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1];
    out.created = plausible(isoMs(field('CreationDate')));
    out.saved = plausible(isoMs(field('ModDate')));
    out.pages = +field('Pages') || null;
    out.app = [field('Creator'), field('Producer')].filter(Boolean).join(' / ') || null;
  } else {
    const head = buf.toString('latin1');
    out.created = plausible(pdfDate((head.match(/\/CreationDate\s*\(D:([^)]*)\)/) || [])[1]));
    out.saved = plausible(pdfDate((head.match(/\/ModDate\s*\(D:([^)]*)\)/) || [])[1]));
  }
  out.text = tool('pdftotext', ['-enc', 'UTF-8', file, '-']) || '';
  return out;
}

const READS = /\.(docx?|rtf|odt|pdf|txt|text|md)$/i;

function readDocument(file) {
  const buf = fs.readFileSync(file);
  const st = fs.statSync(file);
  const base = {
    format: null, text: '', created: null, saved: null, revisions: null, editMinutes: null, words: null, pages: null, app: null, changes: [],
    fileSaved: st.mtimeMs,
    // a copy that kept the creation time shows one earlier than the last save; otherwise it's the copy's own
    fileCreated: st.birthtimeMs && st.birthtimeMs < st.mtimeMs - 60000 ? st.birthtimeMs : null,
  };
  const head = buf.subarray(0, 8).toString('latin1');
  if (head.startsWith('{\\rtf')) {
    const src = buf.toString('latin1');
    return { ...base, format: 'rtf', text: tidy(rtfText(src)), ...rtfInfo(src) };
  }
  if (buf.length >= 8 && buf.readUInt32LE(0) === 0xE011CFD0) {
    const stream = compoundFile(buf);
    if (!stream || !stream('WordDocument')) return base;
    return { ...base, format: 'doc', text: tidy(wordText(stream)), ...summaryInfo(stream('\u0005SummaryInformation')) };
  }
  if (head.startsWith('PK\u0003\u0004')) {
    const zip = zipReader(buf);
    if (!zip) return base;
    const doc = zip('word/document.xml');
    if (doc) {
      const core = zip('docProps/core.xml'), app = zip('docProps/app.xml');
      return {
        ...base, format: 'docx', text: tidy(docxText(doc)), changes: docxChanges(doc, zip('word/comments.xml')),
        created: plausible(isoMs(tag(core, 'dcterms:created'))), saved: plausible(isoMs(tag(core, 'dcterms:modified'))),
        revisions: +tag(core, 'cp:revision') || null, editMinutes: +tag(app, 'TotalTime') || null,
        words: +tag(app, 'Words') || null, pages: +tag(app, 'Pages') || null, app: tag(app, 'Application'),
      };
    }
    const content = zip('content.xml');
    if (content) {
      const meta = zip('meta.xml') || '';
      return {
        ...base, format: 'odt', text: tidy(odtText(content.replace(/^[\s\S]*?<office:body>/, ''))),
        created: plausible(isoMs(tag(meta, 'meta:creation-date'))), saved: plausible(isoMs(tag(meta, 'dc:date'))),
        revisions: +tag(meta, 'meta:editing-cycles') || null, editMinutes: isoMinutes(tag(meta, 'meta:editing-duration')),
        words: +((meta.match(/meta:word-count="(\d+)"/) || [])[1]) || null, app: tag(meta, 'meta:generator'),
      };
    }
    return base;
  }
  if (head.startsWith('%PDF')) { const p = readPdf(file, buf); return { ...base, format: 'pdf', ...p, text: tidy(p.text) }; }
  if (/\.(txt|text|md)$/i.test(file)) return { ...base, format: 'txt', text: tidy(buf.toString('utf8')) };
  return base;
}

// Every document under a folder: [{ file, rel, ...readDocument }], skipping Mac resource forks and lock files
function findDocuments(dir) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('._') || e.name.startsWith('~$') || e.name === '.DS_Store') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (READS.test(e.name) && !/\.(caption|doc)\.txt$/i.test(e.name)) out.push(p);   // not the kit's own captions and document texts
    }
  })(dir);
  return out.sort();
}

// The documents in config.documents' folders, read, for parse-documents.js and source-dump.js:
// [{ rel: path under _raw, name, folder: path inside the configured folder, started, journal, ...readDocument }]
//   started  when it was begun: the earlier of its own creation time and a kept file creation time (not for PDFs,
//            whose creation time is the publisher's)
//   journal  true for files the journals reader (config.journals) dates entry by entry
// Unreadable files and copies with the same text as an earlier document are left out.
function loadDocuments(RAW) {
  const J = config.journals || {};
  const journalFiles = new Set([J.running, ...(J.single || []).map(s => s[0])].filter(Boolean).map(f => `${J.src}/${f}`));
  const out = [], seenText = new Set();
  // an entry may also say `skip` (a regular expression on a file's path inside the folder: files to leave out) and
  // `quiet: true` (no "Document saved" line: for a folder another source already lists day by day, as Google Drive's)
  for (const { dir, skip, quiet } of config.documents || []) {
    const root = path.join(RAW, dir);
    if (!fs.existsSync(root)) continue;
    const out_ = skip ? new RegExp(skip, 'i') : null;
    for (const file of findDocuments(root)) {
      if (out_ && out_.test(path.relative(root, file).replace(/\\/g, '/'))) continue;
      const d = readDocument(file);
      if (!d.format || !d.text) continue;
      const key = d.text.replace(/\s+/g, ' ');
      if (seenText.has(key)) continue;
      seenText.add(key);
      const rel = path.relative(RAW, file).replace(/\\/g, '/');
      const starts = d.format === 'pdf' ? [] : [d.created, d.fileCreated].filter(Boolean);
      out.push({
        ...d, rel, name: path.basename(file), folder: path.relative(root, path.dirname(file)).replace(/\\/g, '/'),
        started: starts.length ? Math.min(...starts) : null, journal: journalFiles.has(rel), quiet: Boolean(quiet),
      });
    }
  }
  return out;
}

module.exports = { readDocument, findDocuments, loadDocuments, rtfText, localToUtc, tool };
