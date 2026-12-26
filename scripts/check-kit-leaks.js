#!/usr/bin/env node
// Before committing to the kit: search every file in it for personal details from a data repo. The words to
// look for come from that repo, never from this file: the owner's names, emails and handles, the PII rules'
// known emails, handles, home streets and nearby towns, former names, device and journal folders (from
// soul-dox.config.js), every person and alias in meta/aliases.json, and the folders under _raw/old-devices/.
// Short or common first names are skipped, so some hits need a human look; none should be real.
//
// Usage: node scripts/check-kit-leaks.js            (data repo found as usual: SOULDOX_DATA or the cwd)
//        node scripts/check-kit-leaks.js --list     (print every hit, not just the first 200)

const fs = require('fs');
const path = require('path');
const { DATA, RAW, KIT } = require('./lib/paths');
const config = require('./lib/config');

const COMMON = new Set(('about after again album amazon april august autumn baby bear bell best black blue book brown chat chris christmas cook dark ' +
  'dream eagle echo english fire friend game gift gold grace grandma grandpa gray green hall happy hill home hope house hunter ivy jade james jordan ' +
  'june king lake lane light link little long love luna mark mason max may meta michael miller moon music nick night north paris park pixel player ' +
  'queen rain reed river rose ruby sage scott shadow smith snow sky spencer star steam stone storm summer taylor team test thomas twitter user ' +
  'walker west white wild wilson wolf young facebook phone unknown mother father none null name names here there video photo photos gemini claude ' +
  'grok chatgpt discord reddit netflix spotify youtube kindle alexa google gmail tiktok instagram telegram bluesky patreon roam audible xbox oculus ' +
  'quest apps jack jean mike sam sean ben eve lana kelsey maria jared carla fred ralph pistol whip saber crow fox bird crash atlas nova iris opal ' +
  'dawn dusk joy mario jess joe josh kim lee jay bob tom tim dan don ann amy eli carl karl bill phil pat nate america crystal buddha ' +
  // words the kit uses in their ordinary sense that also turn up as a handle, a folder or a place in someone's archive
  'south tiff visa trademark john phone-link sd-cards').split(' '));

const words = new Set();
const add = (v, minLen = 4) => {
  for (const s of [].concat(v || [])) {
    const t = String(s).trim().toLowerCase();
    if (t.length < minLen) continue;
    if (!t.includes(' ') && COMMON.has(t)) continue;
    words.add(t);
  }
};
// The literal words in a regex: drop escapes and quantifiers ("cent?er" -> "center"), split on the rest
const fromRegex = re => String(re && re.source || re || '').replace(/\\[bBsSdDwW]/g, ' ').replace(/[?*+]|\{\d*,?\d*\}/g, '')
  .replace(/'/g, '').replace(/[^A-Za-z0-9_-]+/g, ' ').split(/\s+/).filter(w => w.length >= 4);

add(config.owner.name); add(config.owner.displayNames); add(config.owner.emails);
for (const v of Object.values(config.owner.handles || {})) add(v);
add(Object.keys(config.pii.knownEmails)); add(Object.keys(config.pii.knownHandles)); add(Object.values(config.pii.knownHandles));
add(config.pii.localPlaces.flatMap(fromRegex)); add(config.pii.streetNames.flatMap(fromRegex));
for (const [re] of config.formerNames.variants || []) add(fromRegex(re));
for (const r of config.formerNames.others || []) { for (const [re, to] of r.full || []) { add(fromRegex(re)); add(to); } }
for (const d of config.devices.smsExports || []) add(path.basename(d.rel));
for (const b of config.blogs || []) { add(b.name); add(b.dir); add(String(b.base || '').replace(/^https?:\/\//, '').split('/')[0]); }
if (config.journals && config.journals.dir) add(config.journals.dir.split('/').filter(s => !/^(old-devices|text|documents|journal)$/i.test(s))[0]);
for (const a of (config.reddit.accounts || [])) { add(a.dir); add(a.handle); }
const aliasFile = path.join(DATA, 'meta', 'aliases.json');
if (fs.existsSync(aliasFile)) for (const e of Object.values(JSON.parse(fs.readFileSync(aliasFile, 'utf8'))))
  add([e.canonical, ...(e.aliases || []).map(a => a.name)]);
const dev = path.join(RAW, 'old-devices');
if (fs.existsSync(dev)) add(fs.readdirSync(dev));

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const re = new RegExp(`(?<![a-z0-9])(${[...words].sort((a, b) => b.length - a.length).map(esc).join('|')})(?![a-z0-9])`, 'i');

const BINARY = /\.(png|ico|jpe?g|gif|woff2?|zip)$/i;
function* files(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'vendor', 'data', '.cache'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (!BINARY.test(e.name)) yield p;
  }
}
// What a commit could include: tracked and untracked files that .gitignore doesn't exclude (else every file)
function kitFiles() {
  try {
    const out = require('child_process').execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: KIT, encoding: 'utf8' });
    return out.split('\0').filter(f => f && !BINARY.test(f)).map(f => path.join(KIT, f)).filter(f => fs.existsSync(f));
  } catch { return [...files(KIT)]; }
}
// --history: the same search over everything the repository has ever held (each commit's message and the lines
// it added), since what a later commit removed is still published with the history. Prints each word found with
// how many commits brought it in, and the first few places.
if (process.argv.includes('--history')) {
  const out = require('child_process').execFileSync('git', ['log', '--all', '-p', '--no-color', '--format=\x01%h %s'], { cwd: KIT, encoding: 'utf8', maxBuffer: 1 << 30 });
  const found = new Map();   // word -> { commits: Set, where: [] }
  let commit = '', file = '';
  for (const line of out.split('\n')) {
    let text = null;
    if (line[0] === '\x01') { commit = line.slice(1, 8); text = line.slice(9); file = '(message)'; }
    else if (line.startsWith('+++ ')) file = line.slice(6);
    else if (line[0] === '+' && !BINARY.test(file)) text = line.slice(1);
    if (text === null) continue;
    const m = text.match(re);
    if (!m) continue;
    const w = m[0].toLowerCase(), e = found.get(w) || found.set(w, { commits: new Set(), where: [] }).get(w);
    e.commits.add(commit);
    if (e.where.length < 3) e.where.push(`${commit} ${file}: ${text.trim().slice(0, 110)}`);
  }
  for (const [w, e] of [...found].sort((a, b) => b[1].commits.size - a[1].commits.size)) {
    console.log(`[${w}] in ${e.commits.size} commit${e.commits.size === 1 ? '' : 's'}`);
    for (const x of e.where) console.log(`    ${x}`);
  }
  console.log(`${found.size} words found in the history (${words.size} looked for)`);
  process.exit(found.size ? 1 : 0);
}

let hits = 0;
const list = process.argv.includes('--list');
for (const f of kitFiles()) {
  const rel = path.relative(KIT, f).replace(/\\/g, '/');
  fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    const m = line.match(re);
    if (m && (++hits <= 200 || list)) console.log(`${rel}:${i + 1}: [${m[0]}] ${line.trim().slice(0, 160)}`);
  });
}
console.log(`${hits} possible leaks (${words.size} words from ${DATA})`);
process.exitCode = hits ? 1 : 0;
