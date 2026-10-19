// Old journal files saved as text (e.g. extracted from a backup drive), split into dated entries. Everything
// about the files comes from config.journals in the data repo:
//   dir:       folder under _raw holding the extracted .txt files (one per original file: "Journal.rtf.txt")
//   src:       the folder to cite as the source (the originals)
//   running:   a running journal file whose entries start with date headers like "7-29-09" or "8 – 1 - 09"
//   dateFixes: { 'header as written': 'YYYY-MM-DD' } for headers that are wrong
//   undated:   [{ after: 'YYYY-MM-DD', startsWith: /regex/, minBlankLines: 3, date: 'YYYY-MM-DD', title }]: an
//              entry with no header, recognized by its first line following the entry dated `after`
//   single:    [[file, 'YYYY-MM-DD', title]]: files holding one entry each, dated by their heading or last save

const fs = require('fs');
const path = require('path');
const config = require('./config');

function headerDate(line, fixes) {
  const t = line.trim();
  const m = t.match(/^(\d{1,2})\s*[-–]\s*(\d{1,2})\s*[-–]?\s*(\d{2})\b/);
  if (!m || t.length > 40) return null;
  const raw = t.replace(/\s+\d{1,2}:\d\d.*$/, '');
  if (fixes[raw]) return fixes[raw];
  return `20${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

function loadJournals(RAW) {
  const J = config.journals;
  if (!J || !J.dir) return [];
  const dir = path.join(RAW, J.dir);
  if (!fs.existsSync(dir)) return [];
  const fixes = J.dateFixes || {};
  const out = [];
  const main = J.running && path.join(dir, `${J.running}.txt`);
  if (main && fs.existsSync(main)) {
    const L = fs.readFileSync(main, 'utf8').split(/\r?\n/);
    let cur = null, blanks = 0;
    const flush = () => { if (cur) { cur.text = cur.lines.join('\n').trim(); delete cur.lines; out.push(cur); } };
    for (const line of L) {
      const d = headerDate(line, fixes);
      const u = !d && (J.undated || []).find(x => blanks >= (x.minBlankLines || 0) && x.startsWith.test(line) && cur && cur.date === x.after);
      if (d || u) {
        flush();
        cur = { date: d || u.date, title: u ? u.title : 'Journal', source: `${J.src}/${J.running}`, lines: [] };
        if (d) { const rest = line.trim().replace(/^\d{1,2}\s*[-–]\s*\d{1,2}\s*[-–]?\s*\d{2}\s*/, ''); if (rest) cur.lines.push(rest); continue; }
      }
      blanks = line.trim() ? 0 : blanks + 1;
      if (cur) cur.lines.push(line);
    }
    flush();
  }
  for (const [file, date, title] of J.single || []) {
    const f = path.join(dir, `${file}.txt`);
    if (fs.existsSync(f)) out.push({ date, title, source: `${J.src}/${file}`, text: fs.readFileSync(f, 'utf8').trim() });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

module.exports = { loadJournals };
