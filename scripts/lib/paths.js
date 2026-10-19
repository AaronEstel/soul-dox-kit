// Where the archive lives. The kit's scripts read and write a separate data repo: timeline/, people/,
// memory/, meta/, and the unprocessed exports in _raw/. The data repo is found, in order:
//   1. the SOULDOX_DATA environment variable;
//   2. the nearest folder at or above the current directory that holds soul-dox.config.js (so running
//      `node ../soul-dox-kit/scripts/parse-netflix.js` from inside the data repo just works);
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
  if (process.env.SOULDOX_DATA) return path.resolve(process.env.SOULDOX_DATA);
  const up = findUp(process.cwd());
  if (up) return up;
  const inside = path.resolve(__dirname, '..', '..');
  if (fs.existsSync(path.join(inside, 'timeline'))) return inside;
  throw new Error(`Can't find the archive. Run from your data repo (the folder with ${CONFIG_FILE}), or set SOULDOX_DATA to it.`);
}

const DATA = resolveData();

// The unprocessed exports: SOULDOX_RAW, else _raw/ in the data repo or the nearest folder above it that has one
// (a worktree of the data repo shares the main checkout's _raw/, which version control doesn't track).
function resolveRaw() {
  if (process.env.SOULDOX_RAW) return path.resolve(process.env.SOULDOX_RAW);
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.join(DATA, '_raw');
}

module.exports = {
  DATA,
  RAW: resolveRaw(),
  DAILY: path.join(DATA, 'timeline', 'daily'),
  KIT: path.resolve(__dirname, '..', '..'),
  CONFIG_FILE,
};
