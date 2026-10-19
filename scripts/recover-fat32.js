#!/usr/bin/env node
// Recovers the files from a FAT32 card image made by image-sd-card.ps1, read-only, even when the
// partition's boot sector is damaged: it falls back to FAT32's backup boot sector (sector 6), and to the
// second FAT copy wherever the first lies in sectors the imaging log marked unreadable. Files are written
// under <outdir> with their modification times; files touching unreadable sectors are listed as damaged.
// Deleted entries are counted, not recovered.
//
// --orphans is for a card that was quick-formatted (or partly overwritten) after use: the root folder and FAT
// are empty, but the old folders still sit in the data area. It scans every cluster for folders (a "." entry
// that points at itself, followed by ".."), rebuilds the tree from their ".." links, and copies each file's
// clusters contiguously from its start cluster, since the old FAT chains are gone. That's right for files
// written in one go (camera photos, synced music) and wrong for fragmented ones; files whose first bytes
// don't match their type (JPEG, PNG, MP4/M4A, SQLite) are listed as [bad header] but not written. Folders whose
// parent wasn't found go under orphan-<cluster>/.
//
// --carve-jpeg also saves every JPEG that starts at a cluster boundary and isn't already a named, intact
// file, to carved-jpeg/cluster-<n>.jpg, cut at the end-of-image marker and dated from its Exif timestamp.
//
// Usage: node scripts/recover-fat32.js <image> <outdir> [--list] [--orphans] [--carve-jpeg]

const fs = require('fs');
const path = require('path');

const [img, outDir] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const listOnly = process.argv.includes('--list');
const orphans = process.argv.includes('--orphans');
const carve = process.argv.includes('--carve-jpeg');
const claimed = new Set(); // start clusters of named files whose header checked out
if (!img || !outDir) { console.error('Usage: node scripts/recover-fat32.js <image> <outdir> [--list]'); process.exit(1); }

const fd = fs.openSync(img, 'r');
const read = (off, len) => { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, off); return b; };

// unreadable sectors from the imaging log, as byte offsets
const logFile = img.replace(/\.img$/, '.log');
const bad = new Set();
if (fs.existsSync(logFile)) for (const m of fs.readFileSync(logFile, 'utf8').matchAll(/bad sector at byte offset (\d+)/g)) bad.add(+m[1]);
const touchesBad = (off, len) => { for (let s = Math.floor(off / 512) * 512; s < off + len; s += 512) if (bad.has(s)) return true; return false; };

// first FAT32 partition from the MBR (or the whole image if there's no partition table)
const mbr = read(0, 512);
let part = 0;
if (mbr.readUInt16LE(510) === 0xaa55) for (let i = 0; i < 4; i++) {
  const e = mbr.subarray(446 + i * 16, 462 + i * 16);
  if ([0x0b, 0x0c].includes(e[4])) { part = e.readUInt32LE(8) * 512; break; }
}
const isFat32Boot = b => b.readUInt16LE(510) === 0xaa55 && b.toString('latin1', 0x52, 0x57) === 'FAT32';
let boot = read(part, 512), bootNote = 'primary boot sector';
if (!isFat32Boot(boot)) { boot = read(part + 6 * 512, 512); bootNote = 'backup boot sector (the primary is damaged)'; }
if (!isFat32Boot(boot)) throw new Error('No FAT32 boot sector at the partition start or in its backup copy.');

const bps = boot.readUInt16LE(11), spc = boot[13], rsvd = boot.readUInt16LE(14), nfats = boot[16];
const fatSz = boot.readUInt32LE(36), rootClus = boot.readUInt32LE(44);
const clusterBytes = bps * spc;
const fatOff = part + rsvd * bps;
const dataOff = part + (rsvd + nfats * fatSz) * bps;
const label = boot.toString('latin1', 0x47, 0x52).trim();
console.log(`FAT32 "${label}" via ${bootNote}: ${clusterBytes / 1024} KB clusters, FAT of ${(fatSz * bps / 1e6).toFixed(1)} MB x${nfats}`);

const fat1 = read(fatOff, fatSz * bps);
const fat2 = nfats > 1 ? read(fatOff + fatSz * bps, fatSz * bps) : null;
let fatFallbacks = 0;
const next = c => {
  const o = c * 4;
  if (fat2 && touchesBad(fatOff + o, 4)) { fatFallbacks++; return fat2.readUInt32LE(o) & 0x0fffffff; }
  return fat1.readUInt32LE(o) & 0x0fffffff;
};
const totalClusters = Math.floor((boot.readUInt32LE(32) - rsvd - nfats * fatSz) / spc);
const chain = start => {
  const out = [], seen = new Set();
  for (let c = start; c >= 2 && c < 0x0ffffff8 && !seen.has(c) && out.length < 4e6; c = next(c)) { seen.add(c); out.push(c); }
  return out;
};
// with --orphans the FAT is empty, so a file or folder is assumed to run contiguously from its start cluster
const runOf = (start, bytes) => {
  const n = Math.max(1, Math.ceil(bytes / clusterBytes));
  return start >= 2 && start + n - 2 <= totalClusters ? Array.from({ length: n }, (_, i) => start + i) : [];
};
const clusterOff = c => dataOff + (c - 2) * clusterBytes;
const MAGIC = { jpg: ['ffd8ff'], jpeg: ['ffd8ff'], png: ['89504e47'], m4a: ['@4:66747970'], mp4: ['@4:66747970'], '3gp': ['@4:66747970'], db: ['53514c69'], sqlite: ['53514c69'] };
const headerOk = (name, buf) => {
  const sigs = MAGIC[(name.split('.').pop() || '').toLowerCase()];
  if (!sigs || !buf.length) return true;
  return sigs.some(s => { const [at, hexSig] = s.startsWith('@') ? [+s.slice(1, s.indexOf(':')), s.slice(s.indexOf(':') + 1)] : [0, s]; return buf.toString('hex', at, at + hexSig.length / 2) === hexSig; });
};

function readDir(clus) {
  const entries = [];
  let lfn = [];
  let deleted = 0;
  for (const c of orphans ? [clus] : chain(clus)) {
    const b = read(clusterOff(c), clusterBytes);
    for (let i = 0; i < b.length; i += 32) {
      const e = b.subarray(i, i + 32);
      if (e[0] === 0) return { entries, deleted };
      if (e[0] === 0xe5) { deleted++; lfn = []; continue; }
      const attr = e[11];
      if (attr === 0x0f) {
        const part = Buffer.concat([e.subarray(1, 11), e.subarray(14, 26), e.subarray(28, 32)]);
        lfn.unshift(part.toString('utf16le').replace(/[\u0000￿].*$/s, ''));
        continue;
      }
      if (attr & 0x08) { lfn = []; continue; } // volume label
      let base = e.toString('latin1', 0, 8).trimEnd(), ext = e.toString('latin1', 8, 11).trimEnd();
      if (e[12] & 0x08) base = base.toLowerCase();
      if (e[12] & 0x10) ext = ext.toLowerCase();
      const name = lfn.length ? lfn.join('') : base + (ext ? '.' + ext : '');
      lfn = [];
      if (name === '.' || name === '..') continue;
      const t = e.readUInt16LE(22), d = e.readUInt16LE(24);
      const mtime = d ? new Date((d >> 9) + 1980, ((d >> 5) & 15) - 1, d & 31, t >> 11, (t >> 5) & 63, (t & 31) * 2) : null;
      entries.push({ name, dir: !!(attr & 0x10), clus: (e.readUInt16LE(20) << 16) | e.readUInt16LE(26), size: e.readUInt32LE(28), mtime });
    }
  }
  return { entries, deleted };
}

const safe = n => n.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[ .]+$/, '') || '_';
const stats = { files: 0, dirs: 0, bytes: 0, damaged: [], deleted: 0, badHeader: 0 };
const listing = [];
const visited = new Set();
function walk(clus, rel, depth) {
  if (depth > 32 || visited.has(clus)) return;
  visited.add(clus);
  if (!listOnly) fs.mkdirSync(path.join(outDir, ...rel.split('/').filter(Boolean).map(safe)), { recursive: true });
  const { entries, deleted } = readDir(clus);
  stats.deleted += deleted;
  for (const e of entries) {
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    const dest = path.join(outDir, ...relPath.split('/').map(safe));
    if (e.dir) {
      stats.dirs++;
      walk(e.clus, relPath, depth + 1);
      continue;
    }
    stats.files++; stats.bytes += e.size;
    let damaged = false, badHeader = false;
    const clusters = !e.size ? [] : orphans ? runOf(e.clus, e.size) : chain(e.clus);
    if (e.size && clusters.length) badHeader = !headerOk(e.name, read(clusterOff(clusters[0]), 16));
    if (e.size && clusters.length && !badHeader) claimed.add(clusters[0]);
    if (!listOnly && !badHeader) { // a file whose first bytes are wrong is someone else's data; list it only
      const out = fs.openSync(dest, 'w');
      let left = e.size;
      for (const c of clusters) {
        if (left <= 0) break;
        const len = Math.min(clusterBytes, left);
        if (touchesBad(clusterOff(c), len)) damaged = true;
        fs.writeSync(out, read(clusterOff(c), len));
        left -= len;
      }
      if (left > 0) damaged = true; // chain ended early
      fs.closeSync(out);
      if (e.mtime) fs.utimesSync(dest, e.mtime, e.mtime);
    }
    if (damaged) stats.damaged.push(relPath);
    if (badHeader) stats.badHeader++;
    listing.push(`${e.mtime ? e.mtime.toISOString().slice(0, 16).replace('T', ' ') : '?'}\t${e.size}\t${relPath}${damaged ? '\t[damaged]' : ''}${badHeader ? '\t[bad header]' : ''}`);
  }
}
if (!orphans) walk(rootClus, '', 0);
else {
  // find every folder cluster: "." pointing at itself, then ".."
  const found = new Map();
  for (let c = 2; c < totalClusters + 2; c++) {
    const b = read(clusterOff(c), 64);
    if (b.toString('latin1', 0, 11) !== '.          ' || b.toString('latin1', 32, 43) !== '..         ') continue;
    if (((b.readUInt16LE(20) << 16) | b.readUInt16LE(26)) !== c) continue;
    found.set(c, (b.readUInt16LE(52) << 16) | b.readUInt16LE(58));
  }
  // folders listed inside another found folder are walked from there; the rest start a tree of their own
  const children = new Set();
  for (const c of found.keys()) for (const e of readDir(c).entries) if (e.dir) children.add(e.clus);
  const tops = [...found.keys()].filter(c => !children.has(c));
  console.log(`${found.size} old folders found; ${tops.length} have no surviving parent`);
  for (const c of tops) walk(c, `orphan-${c}${found.get(c) ? `-in-${found.get(c)}` : '-in-root'}`, 0);
}

if (carve) {
  // a JPEG ends at the first FFD9 after its start-of-scan marker (inside scan data FF is always followed by 00 or a restart marker)
  const jpegEnd = c => {
    const max = Math.min(30 * 1024 * 1024, (totalClusters + 2 - c) * clusterBytes);
    const b = read(clusterOff(c), max);
    let i = 2;
    while (i + 4 < b.length) {
      if (b[i] !== 0xff) return -1;
      const m = b[i + 1];
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01 || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (m !== 0xda) { i += 2 + len; continue; }
      for (let j = i + 2 + len; j + 1 < b.length; j++) if (b[j] === 0xff && b[j + 1] === 0xd9) return j + 2;
      return -1;
    }
    return -1;
  };
  let saved = 0, broken = 0;
  const dir = path.join(outDir, 'carved-jpeg');
  for (let c = 2; c < totalClusters + 2; c++) {
    if (claimed.has(c) || read(clusterOff(c), 3).toString('hex') !== 'ffd8ff') continue;
    const end = jpegEnd(c);
    if (end < 1024) { broken++; continue; }
    const data = read(clusterOff(c), end);
    const exif = data.subarray(0, 65536).toString('latin1').match(/(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
    const when = exif ? new Date(+exif[1], exif[2] - 1, +exif[3], +exif[4], +exif[5], +exif[6]) : null;
    if (!listOnly) {
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, `cluster-${c}.jpg`);
      fs.writeFileSync(dest, data);
      if (when && when.getFullYear() > 1990) fs.utimesSync(dest, when, when);
    }
    listing.push(`${when ? when.toISOString().slice(0, 16).replace('T', ' ') : '?'}\t${end}\tcarved-jpeg/cluster-${c}.jpg${touchesBad(clusterOff(c), end) ? '\t[damaged]' : ''}`);
    saved++;
  }
  console.log(`carved ${saved} unnamed JPEGs; ${broken} JPEG starts had no readable end`);
}

if (!listOnly) { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, '_listing.tsv'), 'modified (card clock)\tbytes\tpath\n' + listing.join('\n') + '\n'); }
else console.log(listing.slice(0, 60).join('\n'));
console.log(`${stats.files} files in ${stats.dirs} folders, ${(stats.bytes / 1e9).toFixed(2)} GB; ${stats.damaged.length} touch unreadable sectors; ${stats.badHeader} with a header that doesn't match their type; ${stats.deleted} deleted entries not recovered; ${fatFallbacks} FAT lookups used the second copy`);
