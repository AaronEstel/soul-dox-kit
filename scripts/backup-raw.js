#!/usr/bin/env node
// Backs up the exports. _raw/ is never committed, and the timeline is made from it, so it needs a copy somewhere
// else. This mirrors _raw/ to an rclone remote (Google Drive, S3, another disk: anything rclone can reach), and
// keeps what a later run changes or deletes under _versions/<date>/ on the remote instead of losing it.
//
// Set up once: install rclone, run `rclone config` to add a remote, and name it in soul-dox.config.js:
//   backup: {
//     remote: 'gdrive:archive-backup',              // where the copy goes
//     exclude: ['/google/extracted/**'],            // rclone filter patterns, relative to _raw/ (a Takeout holds your Drive: don't copy it back in)
//     also: [{ from: 'E:/more-exports', to: 'more' }],   // other folders to mirror beside it, each to <remote>/<to>
//     rclone: 'C:/tools/rclone.exe',                // when rclone isn't on the PATH
//   }
// Usage: node scripts/backup-raw.js [--dry]         --dry: rclone's own dry run, nothing is copied
//
// Runs with the scheduled upkeep (scripts/upkeep.js --run) once backup.remote is set. A first copy can take days;
// start it by hand and let it run: a later start while one is still going does nothing. Google Drive takes 750 GB
// a day; the run stops there and the next one carries on. The log is _raw/upkeep/backup.log.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { RAW } = require('./lib/paths');
const config = require('./lib/config');

const b = config.backup || {};
if (!b.remote) { console.error('Backup: set backup.remote in soul-dox.config.js (see the top of scripts/backup-raw.js)'); process.exit(1); }
const dry = process.argv.includes('--dry');
const remote = String(b.remote).replace(/\/+$/, '');
const dir = path.join(RAW, 'upkeep');
const LOG = path.join(dir, 'backup.log'), LOCK = path.join(dir, 'backup.lock'), DONE = path.join(dir, 'backup.json');
fs.mkdirSync(dir, { recursive: true });

// one at a time: a first copy outlasts the next night's run
try {
  const held = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
  let alive = true;
  try { process.kill(held.pid, 0); } catch { alive = false; }
  if (alive) { console.log(`Backup: the one started ${held.at.slice(0, 16).replace('T', ' ')} UTC is still running`); process.exit(0); }
} catch { /* no lock */ }
fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
const release = () => { try { fs.rmSync(LOCK, { force: true }); } catch { /* gone */ } };
process.on('exit', release);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));

const today = new Date().toISOString().slice(0, 10);
const pairs = [{ from: RAW, to: 'raw', exclude: ['/upkeep/backup.log', '/upkeep/backup.lock', ...(b.exclude || [])] },
  ...(b.also || []).filter((a) => a && a.from && a.to).map((a) => ({ from: a.from, to: String(a.to).replace(/^\/+|\/+$/g, ''), exclude: a.exclude || [] }))];

let ok = true;
const notes = [];
for (const p of pairs) {
  if (!fs.existsSync(p.from)) { notes.push(`${p.to}: ${p.from} isn't there`); ok = false; continue; }
  fs.appendFileSync(LOG, `\n${new Date().toISOString()} ${dry ? 'dry run' : 'sync'} ${p.from} -> ${remote}/${p.to}\n`);
  const out = fs.openSync(LOG, 'a');
  const args = ['sync', p.from, `${remote}/${p.to}`, '--backup-dir', `${remote}/_versions/${today}/${p.to}`,
    ...p.exclude.flatMap((e) => ['--exclude', e]),
    '--transfers', '4', '--checkers', '8', '--drive-chunk-size', '64M', '--drive-stop-on-upload-limit',
    '--stats', '30m', '--stats-one-line', '--stats-log-level', 'NOTICE', '--log-level', 'NOTICE',
    ...(dry ? ['--dry-run'] : []), ...(b.flags || [])];
  const r = spawnSync(b.rclone || 'rclone', args, { stdio: ['ignore', out, out] });
  fs.closeSync(out);
  if (r.error) { notes.push(`${p.to}: couldn't run rclone (${r.error.message})`); ok = false; continue; }
  // what rclone last said of its progress: "1.234 GiB / 1.234 GiB, 100%, …"
  const tail = fs.readFileSync(LOG, 'utf8').slice(-6000).split(/\r?\n/).filter(Boolean);
  const stats = [...tail].reverse().find((l) => /\d+%|Transferred|There was nothing to transfer/.test(l)) || '';
  const said = stats.replace(/^\S+ \S+ (NOTICE|INFO)\s*:\s*/, '').trim().slice(0, 120);
  if (r.status === 0) notes.push(`${p.to}: ${said || 'up to date'}`);
  else if (/upload limit|userRateLimitExceeded|uploadLimitExceeded/i.test(tail.join('\n'))) notes.push(`${p.to}: reached the remote's daily upload limit; the next run carries on`);
  else { notes.push(`${p.to}: rclone stopped with code ${r.status}${said ? ` (${said})` : ''}; see _raw/upkeep/backup.log`); ok = false; }
}
const summary = `Backup${dry ? ' (dry run)' : ''} to ${remote}: ${notes.join('; ')}`;
if (ok && !dry) fs.writeFileSync(DONE, JSON.stringify({ at: new Date().toISOString(), summary }, null, 2));
console.log(summary);
process.exitCode = ok ? 0 : 1;
