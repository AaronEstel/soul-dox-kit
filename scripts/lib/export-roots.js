// Several copies of one service's export, read as one. Meta's scheduled exports (Accounts Center → Export your
// information → to Google Drive, weekly) each hold only what is new since the one before, as a folder tree shaped
// like the full download and with the same file names. Unpacking one over the full download would replace a file
// of years with a file of a week, so they are kept apart and read side by side:
//
//   _raw/facebook/extracted/                              the full download (JSON, all time)
//   _raw/Instagram/extracted/
//   _raw/meta-drive/<meta-…>/facebook-<name>-<date>-…/    each scheduled export, as scripts/pull-drive-exports.js
//   _raw/meta-drive/<meta-…>/instagram-<name>-<date>-…/   copies it from Drive
//
// manyRoots(plugin, 'facebook' | 'instagram') wraps a plugin whose folder function gives ctx.exportRoot when it is
// set: its read() then runs once for each tree, oldest first, and a record a later tree repeats (the first
// scheduled export covers a year the full download mostly has) is taken once.

const fs = require('fs');
const path = require('path');

const FULL = { facebook: ['facebook', 'extracted'], instagram: ['Instagram', 'extracted'] };

function roots(ctx, kind) {
  const out = [path.join(ctx.RAW, ...FULL[kind])].filter((d) => fs.existsSync(d));
  const drive = path.join(ctx.RAW, 'meta-drive');
  if (fs.existsSync(drive)) {
    for (const batch of fs.readdirSync(drive).sort()) {
      const dir = path.join(drive, batch);
      let kids = []; try { kids = fs.readdirSync(dir); } catch { continue; }
      for (const k of kids.sort()) if (k.toLowerCase().startsWith(`${kind}-`) && fs.statSync(path.join(dir, k)).isDirectory()) out.push(path.join(dir, k));
    }
  }
  return out;
}

function manyRoots(plugin, kind) {
  const under = (ctx, root) => Object.assign(Object.create(ctx), { exportRoot: root });
  return {
    ...plugin,
    folder: [].concat(plugin.folder || [], 'meta-drive'),
    detect: (ctx) => roots(ctx, kind).some((root) => { try { return plugin.detect(under(ctx, root)); } catch { return false; } }),
    *read(ctx) {
      const seen = new Set();
      for (const [n, root] of roots(ctx, kind).entries()) {
        const c = under(ctx, root);
        let ok; try { ok = plugin.detect(c); } catch { ok = false; }
        if (!ok) continue;   // a scheduled export with nothing of this plugin's in it
        // a record an earlier tree had is skipped; two alike within one tree are both kept, as they always were
        const here = [];
        for (const r of plugin.read(c)) {
          const key = JSON.stringify([r.kind, r.time ?? r.day, r.thread, r.author, r.text, r.data]);
          if (seen.has(key)) continue;
          here.push(key);
          yield n ? { ...r, id: `x${n}:${r.id}` } : r;   // ids are positions in a file: the same position in another tree is another record
        }
        for (const k of here) seen.add(k);
      }
    },
  };
}

module.exports = { roots, manyRoots };
