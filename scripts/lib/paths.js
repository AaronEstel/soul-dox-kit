// Where the archive lives. The kit's scripts read and write a separate data repo: timeline/, people/,
// memory/, meta/, and the unprocessed exports in _raw/. The data repo is found, in order:
//   1. the nearest folder at or above the current directory that holds soul-dox.config.js (so running
//      `node ../soul-dox-kit/scripts/parse-netflix.js` from inside the data repo, or from a worktree of it,
//      writes there);
//   2. the SOULDOX_DATA environment variable, for running from anywhere else (the viewer, scheduled tasks);
//   3. the folder above scripts/, when the scripts sit inside the data repo itself (the original
//      single-repo layout).
const fs = require('fs');
const path = require('path');

const CONFIG_FILE = 'soul-dox.config.js';

function findUp(start) {
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, CONFIG_FILE))) return d;
    if (path.dirname(d) === d) return null;
  }
}

function resolveData() {
  const up = findUp(process.cwd());
  if (up) return up;
  if (process.env.SOULDOX_DATA) return path.resolve(process.env.SOULDOX_DATA);
  const inside = path.resolve(__dirname, '..', '..');
  if (fs.existsSync(path.join(inside, 'timeline'))) return inside;
  throw new Error(`Can't find the archive. Run from your data repo (the folder with ${CONFIG_FILE}), or set SOULDOX_DATA to it.`);
}

const DATA = resolveData();

// A folder that version control doesn't track, in the data repo or the nearest folder above it that has one:
// a worktree of the data repo shares the main checkout's.
function sharedDir(name) {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.join(DATA, name);
}

// The main checkout: DATA itself, or for a worktree of the data repo, the folder above it whose .git is a
// directory. Files the viewer writes and agents add to (meta/questions.md) live there.
function mainCheckout() {
  for (let dir = DATA, i = 0; i < 6; i++) {
    try { if (fs.statSync(path.join(dir, '.git')).isDirectory() && fs.existsSync(path.join(dir, CONFIG_FILE))) return dir; } catch {}
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return DATA;
}

module.exports = {
  DATA,
  MAIN: mainCheckout(),
  // the unprocessed exports
  RAW: process.env.SOULDOX_RAW ? path.resolve(process.env.SOULDOX_RAW) : sharedDir('_raw'),
  // the search index (build-index.js)
  INDEX: process.env.SOULDOX_INDEX ? path.resolve(process.env.SOULDOX_INDEX) : sharedDir('.souldox-index'),
  DAILY: path.join(DATA, 'timeline', 'daily'),
  KIT: path.resolve(__dirname, '..', '..'),
  CONFIG_FILE,
};
