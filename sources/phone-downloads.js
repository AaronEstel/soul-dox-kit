// The files in each copied phone's Download folder (config.devices.downloads: [{ dir, label, sub }], oldest phone
// first), on the day they landed by the copies' modified times. A file already seen on an earlier phone (same name
// and size, carried over at setup) counts once, on the phone it first appeared on. Images and videos are
// attachments, so they're captioned and transcribed with the rest. Timeline: one line per phone per day.

const fs = require('fs');
const path = require('path');

const IMG = /\.(png|jpe?g|webp|gif|heic)$/i, VID = /\.(mp4|webm|mov|3gp)$/i;
const KINDS = { pdf: 'PDF', xls: 'spreadsheet', xlsx: 'spreadsheet', csv: 'spreadsheet', vcf: 'contact card', 'x-vcard': 'contact card', zip: 'ZIP', apk: 'app installer', mp3: 'audio file', m4a: 'audio file', txt: 'text file', epub: 'ebook', docx: 'document', doc: 'document' };
const kind = (f) => (IMG.test(f) ? 'image' : VID.test(f) ? 'video' : KINDS[(f.split('.').pop() || '').toLowerCase()] || 'file');
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
// a transcript or caption the kit wrote beside a file ("clip.mp4.txt", "photo.jpg.caption.txt"), not a download
const sidecar = (dir, f) => /\.txt$/i.test(f) && fs.existsSync(path.join(dir, f.replace(/(\.caption)?\.txt$/i, ''))) && /\.\w+$/.test(f.replace(/(\.caption)?\.txt$/i, ''));
// a readable name: no hashes or long id numbers; Sora's "20250331_2306_<title>_remix_<id>.png" becomes its title
function clean(name) {
  let n = name.replace(/\.[^.]+$/, '');
  const sora = n.match(/^\d{8}_\d{4}_(.+?)_remix_[0-9a-z]+$/i);
  if (sora) return sora[1];
  n = n.replace(/^https?_+/, '').replace(/[_+]+/g, ' ').replace(/%20/g, ' ');
  n = n.split(/[\s-]+/).filter((t) => !/^[0-9a-f]{16,}$/i.test(t) && !/^\d{6,}$/.test(t) && !/^[0-9a-z]{20,}$/i.test(t)).join(' ').replace(/\s+/g, ' ').trim();
  return n.length >= 3 && /[a-z]{3}/i.test(n) ? n.slice(0, 80) : '';
}

module.exports = {
  id: 'phone-downloads',
  name: 'Phone downloads',
  describe: "a phone's Download folder copied into _raw/old-devices/<phone>/ (config.devices.downloads)",
  folder: 'old-devices',
  detect: (ctx) => ((ctx.config.devices || {}).downloads || []).length > 0,
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const seen = new Set();
    for (const ph of ctx.config.devices.downloads) {
      const dir = path.join(ctx.RAW, 'old-devices', ph.dir, ph.sub);
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith('.') || sidecar(dir, f)) continue;
        const st = fs.statSync(path.join(dir, f));
        if (!st.isFile()) continue;
        const key = `${f}|${st.size}`;
        const again = seen.has(key);
        seen.add(key);
        yield {
          id: `${ph.dir}/${f}`, kind: 'download', time: st.mtimeMs, text: clean(f),
          attachments: IMG.test(f) || VID.test(f) ? [{ type: VID.test(f) ? 'video' : 'photo', path: path.join(dir, f) }] : [],
          shadowed: again,   // the same file carried over from an earlier phone
          data: { phone: ph.label, name: f, src: `_raw/old-devices/${ph.dir}/${ph.sub}/` },
          ref: { file: ctx.rel(path.join(dir, f)) },
        };
      }
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) if (!r.shadowed) (by.get(r.data.phone) || by.set(r.data.phone, []).get(r.data.phone)).push(r);
    const out = [];
    for (const [phone, xs] of by) {
      xs.sort((a, b) => a.time - b.time);
      const kinds = {};
      for (const x of xs) kinds[kind(x.data.name)] = (kinds[kind(x.data.name)] || 0) + 1;
      const summary = Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => plural(n, k)).join(', ');
      // documents and videos first, then image titles
      const named = [...xs.filter((x) => !IMG.test(x.data.name)), ...xs.filter((x) => IMG.test(x.data.name))].map((x) => x.text).filter(Boolean);
      const counts = {};
      for (const n of named) counts[n] = (counts[n] || 0) + 1;
      const list = Object.entries(counts).map(([n, c]) => (c > 1 ? `${n} (${c})` : n));
      const shown = list.slice(0, 12).join('; ') + (list.length > 12 ? `; and ${list.length - 12} more` : '');
      out.push({ time: xs[0].time, label: `Downloaded on ${phone}`, aside: summary, text: shown, ref: { file: xs[0].data.src } });
    }
    return out;
  },
};
