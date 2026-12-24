#!/usr/bin/env node
// Brings down the exports that services deliver to Google Drive on a schedule, and unpacks them where the plugins
// read:
//   Google Takeout ("Add to Drive", every month or two)  Drive: Takeout/takeout-*.zip
//       -> downloaded to _raw/google/takeout-drive/, unzipped over _raw/google/extracted/ (a later export's files
//          replace the earlier ones'; products it leaves out, such as Mail, stay as they were), then the zip is
//          deleted here (it stays in Drive)
//   Meta (Accounts Center → Export your information → Google Drive, weekly)  Drive: meta-<date>/<facebook|instagram>-…/
//       -> copied to _raw/meta-drive/meta-<date>/<facebook|instagram>-<day>/ and left as it is: each holds only
//          what's new, so the plugins read them beside the full download (lib/export-roots.js)
//
// It needs rclone and a remote that can read the whole Drive, named in soul-dox.config.js:
//   driveExports: { remote: 'gdrive-ro:', rclone: 'C:/tools/rclone.exe' }     // rclone: when it isn't on the PATH
// (`rclone config create gdrive-ro drive scope drive.readonly`: read-only is enough, and a remote made for backups
// with the drive.file scope sees only its own files). Nothing in Drive is changed or deleted.
//
// Usage: node scripts/pull-drive-exports.js [--dry] [--no-read] [--keep-zips]

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');

const cfg = config.driveExports || {};
if (!cfg.remote) { console.log('Drive exports: no driveExports.remote in soul-dox.config.js'); process.exit(0); }
const REMOTE = cfg.remote.endsWith(':') || cfg.remote.endsWith('/') ? cfg.remote : `${cfg.remote}/`;
const RCLONE = cfg.rclone || (config.backup || {}).rclone || 'rclone';
const dry = process.argv.includes('--dry'), keepZips = process.argv.includes('--keep-zips');

const rclone = (args, opts = {}) => spawnSync(RCLONE, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
function lsjson(dir, extra = []) {
  const r = rclone(['lsjson', `${REMOTE}${dir}`, ...extra]);
  if (r.error) throw new Error(`couldn't run rclone (${r.error.message})`);
  if (r.status !== 0) { if (/directory not found/i.test(r.stderr || '')) return []; throw new Error((r.stderr || '').trim().split('\n').pop() || 'rclone failed'); }
  return JSON.parse(r.stdout || '[]');
}
// a zip, unpacked over a folder (Windows 10's own tar reads zip64; elsewhere unzip)
function unzip(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const win = process.platform === 'win32' && fs.existsSync('C:/Windows/System32/tar.exe');
  const r = win ? spawnSync('C:/Windows/System32/tar.exe', ['-xf', zip, '-C', dest], { encoding: 'utf8' }) : spawnSync('unzip', ['-o', '-q', zip, '-d', dest], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`couldn't unpack ${path.basename(zip)}: ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`);
}
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

const said = [];
let changed = false;
try {
  // ---- Google Takeout ----
  const tdir = path.join(RAW, 'google', 'takeout-drive'), doneFile = path.join(tdir, 'unpacked.json');
  const done = readJson(doneFile, {});
  const zips = lsjson('Takeout').filter((f) => !f.IsDir && /^takeout-.*\.zip$/i.test(f.Name) && !done[f.Name]);
  if (zips.length) {
    const size = zips.reduce((n, f) => n + (f.Size || 0), 0);
    if (dry) said.push(`Takeout: ${zips.length} new zips (${(size / 2 ** 30).toFixed(1)} GB) to bring down`);
    else {
      fs.mkdirSync(tdir, { recursive: true });
      for (const f of zips.sort((a, b) => a.Name.localeCompare(b.Name))) {
        const local = path.join(tdir, f.Name);
        if (!fs.existsSync(local) || fs.statSync(local).size !== f.Size) {
          const r = rclone(['copyto', `${REMOTE}Takeout/${f.Name}`, local], { stdio: 'ignore' });
          if (r.status !== 0) throw new Error(`couldn't download ${f.Name}`);
        }
        unzip(local, path.join(RAW, 'google', 'extracted'));
        done[f.Name] = { size: f.Size, at: new Date().toISOString() };
        fs.writeFileSync(doneFile, JSON.stringify(done, null, 1));
        if (!keepZips) fs.rmSync(local);
      }
      said.push(`Takeout: ${zips.length} zips (${(size / 2 ** 30).toFixed(1)} GB) unpacked into _raw/google/extracted/`);
      changed = true;
    }
  }

  // ---- Meta ----
  const mdir = path.join(RAW, 'meta-drive');
  const batches = lsjson('', ['--dirs-only']).filter((d) => /^meta-\d{4}-/i.test(d.Name) && !fs.existsSync(path.join(mdir, d.Name)));
  for (const b of batches.sort((a, c) => a.Name.localeCompare(c.Name))) {
    if (dry) { said.push(`Meta: ${b.Name} to bring down`); continue; }
    // into a folder of its own, under a temporary name until it is whole
    const tmp = path.join(mdir, `.${b.Name}.partial`), dest = path.join(mdir, b.Name);
    fs.rmSync(tmp, { recursive: true, force: true });
    const r = rclone(['copy', `${REMOTE}${b.Name}`, tmp, '--transfers', '8'], { stdio: 'ignore' });
    if (r.status !== 0) throw new Error(`couldn't download ${b.Name}`);
    // "facebook-<account>-2026-12-23-<code>" -> "facebook-2026-12-23": the account's name stays out of every citation
    for (const k of fs.existsSync(tmp) ? fs.readdirSync(tmp) : []) {
      const m = k.match(/^(facebook|instagram)-.*-(\d{4}-\d{2}-\d{2})-[A-Za-z0-9]+$/i);
      if (m && !fs.existsSync(path.join(tmp, `${m[1].toLowerCase()}-${m[2]}`))) fs.renameSync(path.join(tmp, k), path.join(tmp, `${m[1].toLowerCase()}-${m[2]}`));
    }
    if (!fs.existsSync(tmp)) continue;   // an export Meta made the folder for and hasn't filled yet: next time
    fs.renameSync(tmp, dest);
    said.push(`Meta: ${b.Name} (${fs.readdirSync(dest).join(', ')})`);
    changed = true;
  }
} catch (e) {
  console.error(`Drive exports: ${e.message}`);
  process.exit(1);
}

console.log(`Drive exports: ${said.length ? said.join('; ') : 'nothing new in Drive'}${dry && said.length ? ' (--dry: nothing was fetched)' : ''}`);
if (changed && !process.argv.includes('--no-read')) spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), '--all'], { stdio: 'inherit' });
