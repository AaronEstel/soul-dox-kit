#!/usr/bin/env node
// Create a new, empty archive (a "data repo") from templates/data-repo/: the folder layout, the agent
// instructions (CLAUDE.md and the /ingest and /rollup commands), starter memory and meta files, and a
// minimal soul-dox.config.js. Keep the data repo private; the kit holds nothing personal.
//
// Usage: node scripts/init-data-repo.js <folder> --owner "Jane" [--tz America/Chicago] [--git]
//   --owner  the name the archive is about, as it should appear in timeline lines
//   --tz     the time zone exports' local times are in (default: this computer's)
//   --git    also run `git init` in the new folder

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const target = args.find((a, i) => !a.startsWith('--') && !['--owner', '--tz'].includes(args[i - 1]));
const owner = opt('--owner');
if (!target || !owner) {
  console.log('Usage: node scripts/init-data-repo.js <folder> --owner "Jane" [--tz America/Chicago] [--git]');
  process.exit(1);
}
const tz = opt('--tz') || Intl.DateTimeFormat().resolvedOptions().timeZone;
const KIT = path.resolve(__dirname, '..');
const TPL = path.join(KIT, 'templates', 'data-repo');
const dest = path.resolve(target);
if (fs.existsSync(path.join(dest, 'timeline')) || fs.existsSync(path.join(dest, 'soul-dox.config.js'))) {
  console.log(`${dest} already looks like an archive; nothing written.`);
  process.exit(1);
}
// How the archive's docs refer to the kit: relative when they're near each other (siblings), else absolute.
const rel = path.relative(dest, KIT).replace(/\\/g, '/') || '.';
const kitRel = rel.startsWith('../../..') ? KIT.replace(/\\/g, '/') : rel;
const RENAME = { gitignore: '.gitignore', 'env.example': '.env.example', 'mcp.json': '.mcp.json' };

let n = 0;
(function copy(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name);
    const out = path.join(to, RENAME[e.name] || e.name);
    if (e.isDirectory()) { copy(src, out); continue; }
    let text = fs.readFileSync(src, 'utf8');
    if (/\.(md|json|js|example)$|^\.?gitignore$/.test(e.name)) text = text.replace(/\{\{OWNER\}\}/g, owner).replace(/\{\{KIT\}\}/g, kitRel);
    fs.writeFileSync(out, text);
    n++;
  }
})(TPL, dest);

fs.mkdirSync(path.join(dest, '_raw'), { recursive: true });
fs.writeFileSync(path.join(dest, 'soul-dox.config.js'), `// Personal settings for soul-dox-kit (${kitRel}). Every option is documented in
// ${kitRel}/templates/soul-dox.config.example.js; add them here as your sources need them.
module.exports = {
  owner: {
    name: ${JSON.stringify(owner)},
    displayNames: [],   // how Facebook/Messenger print your name, e.g. ['${owner} Lastname']
    emails: [],
    handles: {},
  },
  timezone: ${JSON.stringify(tz)},
  pii: {},
  formerNames: {},
  devices: {},
};
`);
n++;
if (args.includes('--git')) execFileSync('git', ['init', '-q'], { cwd: dest, stdio: 'inherit' });
console.log(`Created ${dest} (${n} files). Next:
  1. Fill in soul-dox.config.js (your display names, handles, time zone).
  2. Request your exports: ${kitRel}/docs/sources.md, and unpack them under _raw/ as it describes.
  3. From ${dest}, run the parsers, e.g. node ${kitRel}/scripts/parse-facebook-posts.js
  4. Open an agent in ${dest} and run /rollup for the months that have data.`);
