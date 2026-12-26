#!/usr/bin/env node
// Checks the tags (lib/tags.js, tag.js, dossier.js and what reads them) against a small archive made up for the
// purpose in the system's temp folder: a chat export of a few messages read by a plugin of its own, three
// dossiers, an alias, a former name and a pretend worktree. Nothing of a real archive is read or written: every
// command is run from inside the made-up one, which is how the kit finds its data repo (lib/paths.js), with the
// SOULDOX_* variables cleared.
//
// It adds tags (anchored, with a quote, by an alias, on a topic, unanchored), has the ones that must be refused
// refused (a quote that isn't in the record, words several records hold, an unknown person, the same tag twice),
// adds from many processes at once and counts the lines, lists, renders, drops and renames, reads the dossier as
// the command line, the search index's passages, the MCP server and the viewer give it, looks for the tags in a dump, and
// re-reads the export with every id shifted and one message gone to see --check follow the rest.
//
// Usage: node scripts/check-tags.js [--keep]     --keep leaves the made-up archive in place and says where
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const SCRIPTS = __dirname;
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'souldox-check-tags-'));
const REPO = path.join(ROOT, 'repo'), WORKTREE = path.join(REPO, 'worktree');
const TAGS = path.join(REPO, 'meta', 'tags.jsonl');

// the environment without anything that points at a real archive
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^SOULDOX_/.test(k)));
const run = (script, args = [], { cwd = REPO, input } = {}) => {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd, env, encoding: 'utf8', input });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '', all: `${r.stdout || ''}${r.stderr || ''}` };
};
const start = (script, args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd: REPO, env, stdio: 'ignore' });
  p.on('close', resolve);
});
const write = (rel, text, root = REPO) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const tags = () => { try { return fs.readFileSync(TAGS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

let passed = 0, failed = 0;
function ok(name, pass, detail = '') {
  if (pass) { passed++; console.log(`ok    ${name}`); } else { failed++; console.log(`FAIL  ${name}${detail ? `\n      ${String(detail).trim().replace(/\n/g, '\n      ')}` : ''}`); }
  return pass;
}

// ---------------------------------------------------------------------------------------------- the archive
const CONFIG = `module.exports = {
  owner: { name: 'Me' },
  timezone: 'UTC',
  formerNames: { variants: [[/\\bJanet Roe\\b/g, 'Jane Doe']] },
};
`;
// A plugin whose ids are positions in the export, so a message put in front moves every one of them
const PLUGIN = `const fs = require('fs');
const path = require('path');
const file = (ctx) => path.join(ctx.RAW, 'chat', 'export.json');
module.exports = {
  id: 'chat', name: 'Chat', folder: 'chat', dump: 'thread', identity: 'content', keep: false,
  detect: (ctx) => fs.existsSync(file(ctx)),
  *read(ctx) {
    const ref = { file: ctx.rel(file(ctx)) };
    for (const [i, m] of JSON.parse(fs.readFileSync(file(ctx), 'utf8')).entries()) {
      yield { id: String(i), kind: 'message', time: Date.parse(m.at), thread: 'Chat: ' + m.with, author: m.from, text: m.text, ref };
    }
  },
  lines(records) {
    const by = new Map();
    for (const r of records) by.set(r.thread, (by.get(r.thread) || 0) + 1);
    return [...by].map(([label, n]) => ({ label, text: n + ' message' + (n === 1 ? '' : 's'), ref: records[0].ref }));
  },
};
`;
const MESSAGES = [
  { at: '2019-06-12T18:02:33Z', with: 'Jane Doe', from: 'Jane Doe', text: 'We got the keys today!\nCome see the house on Saturday.' },
  { at: '2019-06-12T18:05:00Z', with: 'Jane Doe', from: 'Me', text: 'That\u2019s wonderful \u2014 see you Saturday' },
  { at: '2019-06-12T18:06:00Z', with: 'Jane Doe', from: 'Jane Doe', text: 'see you Saturday' },
  { at: '2019-06-12T19:00:00Z', with: 'Sam Lee', from: 'Sam Lee', text: 'Your drawing of the heron is the best thing I\u2019ve seen all year. Write to me at sam.lee@example.com' },
  { at: '2019-06-13T10:00:00Z', with: 'Jane Doe', from: 'Jane Doe', text: 'I\u2019d love a cast-iron pan for the new kitchen' },
  { at: '2019-06-14T09:30:00Z', with: 'Sam Lee', from: 'Sam Lee', text: 'Janet Roe told me she starts at the bakery in July' },
];
const JANE = '# Jane Doe\n- **Relationship:** friend from school\n- **Notes:** Written by hand.\n';

for (const root of [REPO, WORKTREE]) {
  write('soul-dox.config.js', CONFIG, root);
  write('sources/chat.js', PLUGIN, root);
  write('people/jane-doe.md', JANE, root);
}
fs.mkdirSync(path.join(REPO, '.git'));               // what makes it the main checkout (lib/paths.js)
write('.git', 'gitdir: ../.git/worktrees/worktree\n', WORKTREE);
write('people/sam-lee.md', '# Sam Lee\n- **Relationship:** neighbour\n');
write('people/samuel-lee.md', '# Samuel Lee\n- **Relationship:** the same neighbour, under his full name\n');
write('people/pat-kim.md', '# Pat Kim\n- **Relationship:** nobody has tagged anything about Pat\n');
write('meta/aliases.json', JSON.stringify({ 'jane-doe': { canonical: 'Jane Doe', dossier: 'people/jane-doe.md', aliases: [{ name: 'janed', platform: 'Chat' }] } }, null, 1));
write('_raw/chat/export.json', JSON.stringify(MESSAGES, null, 1));
fs.mkdirSync(path.join(REPO, '.souldox-index'));

async function main() {
  let r = run('run-source.js', ['chat']);
  if (!ok('the made-up export is read into its own store', r.code === 0 && fs.existsSync(path.join(REPO, '.souldox-index', 'archive.db')), r.all)) return;

  // ---- adding
  r = run('tag.js', ['jane-doe', '2019-06-12', 'Moved into the new house.', '--kind', 'event', '--match', 'GOT THE   KEYS', '--quote', 'We got the keys today! Come see the house']);
  let all = tags();
  ok('add: anchored on the record that holds the words, quote verified across a line break', r.code === 0 && all.length === 1 && all[0].record && all[0].record.plugin === 'chat' && all[0].record.id === '0' && all[0].person === 'jane-doe' && /^[a-z0-9]+-[a-z0-9]{4}$/.test(all[0].id) && all[0].by === 'agent', r.all);
  const first = all[0];

  r = run('tag.js', ['jane-doe', '2019-06-12', 'Has the keys.', '--match', 'got the keys', '--quote', 'we got the house keys today']);
  ok('add: a quote the record does not hold is refused, with the nearest text', r.code === 1 && /not in that record/.test(r.err) && /We got the keys today/.test(r.err) && tags().length === 1, r.all);

  r = run('tag.js', ['jane-doe', '2019-06-12', 'Saturday plans.', '--match', 'see you saturday']);
  ok('add: words that several records hold are refused, and the records listed', r.code === 1 && /2 records/.test(r.err) && /18:05/.test(r.err) && /18:06/.test(r.err) && tags().length === 1, r.all);

  r = run('tag.js', ['jane-doe', '2019-06-12', 'Nothing like it.', '--match', 'a submarine in the garden']);
  ok('add: words no record holds are refused', r.code === 1 && /no record on 2019-06-12 holds/.test(r.err) && tags().length === 1, r.all);

  r = run('tag.js', ['nobody-here', '2019-06-12', 'Someone unknown.']);
  ok('add: an unknown person is refused', r.code === 1 && /no dossier or alias/.test(r.err) && tags().length === 1, r.all);
  r = run('tag.js', ['nobody-here', '2019-06-12', 'Someone unknown.', '--new', '--dry']);
  ok('add: --new takes the slug, and --dry writes nothing', r.code === 0 && /would add 1 tag/.test(r.out) && tags().length === 1, r.all);

  r = run('tag.js', ['jane-doe', '2019-06-12', 'Moved into the new house.', '--kind', 'event', '--match', 'got the keys', '--quote', 'We got the keys today! Come see the house']);
  ok('add: the same tag twice is refused', r.code === 1 && /already tagged/.test(r.err) && tags().length === 1, r.all);

  r = run('tag.js', ['janed', '2019-06-13', 'Wants a cast-iron pan.', '--kind', 'want', '--quote', "I'd love a cast-iron pan", '--by', 'tester']);
  all = tags();
  ok('add: a handle resolves to its dossier, a straight quote finds a curly one, the quote alone finds the record', r.code === 0 && all.length === 2 && all[1].person === 'jane-doe' && all[1].record.id === '4' && all[1].by === 'tester', r.all);

  r = run('tag.js', ['Sam Lee', '2019-06-12', 'Praised the heron drawing; wrote from sam.lee@example.com.', '--kind', 'compliment', '--quote', 'the best thing I\u2019ve seen all year. Write to me at sam.lee@example.com']);
  all = tags();
  ok('add: a dossier\'s title resolves, and identifiers are masked in what is written', r.code === 0 && all.length === 3 && all[2].person === 'sam-lee' && !JSON.stringify(all[2]).includes('sam.lee@'), r.all);

  r = run('tag.js', ['jane-doe', '2019-06-14', 'Starts at the bakery in July.', '--plugin', 'chat', '--quote', 'Jane Doe told me she starts at the bakery']);
  all = tags();
  ok('add: words quoted as the dump shows them (a former name replaced) are found, and the former name is not written', r.code === 0 && all.length === 4 && all[3].record.id === '5' && !fs.readFileSync(TAGS, 'utf8').includes('Janet'), r.all);

  r = run('tag.js', ['sam-lee', '2019-06-15', 'Came out to the lake.', '--kind', 'met']);
  const r2 = run('tag.js', ['2019-06-12', 'Thinks every house should have a porch.', '--topic', 'beliefs', '--kind', 'position']);
  all = tags();
  ok('add: a tag on a day alone, and one on a topic, rest on no record', r.code === 0 && r2.code === 0 && all.length === 6 && !all[4].record && all[5].topic === 'beliefs' && !all[5].person, r.all + r2.all);

  write('batch.jsonl', [
    { person: 'jane-doe', day: '2019-06-12', text: 'Asked us over for Saturday.', kind: 'event', match: 'come see the house' },
    { person: 'jane-doe', day: '2019-06-12', text: 'Not there.', quote: 'we sold the house' },
    { person: 'sam-lee', day: '2019-06-12', kind: 'quote', quote: 'Your drawing of the heron' },
  ].map((x) => JSON.stringify(x)).join('\n'));
  r = run('tag.js', ['--file', 'batch.jsonl']);
  ok('add --file: the one refused is named with its reason, the rest are added', r.code === 1 && /line 2: .*refused/.test(r.err) && /added 2 tags/.test(r.out) && tags().length === 8, r.all);

  // ---- many writers at once
  const WRITERS = 8, EACH = 25, before = tags().length;
  for (let w = 0; w < WRITERS; w++) write(`many-${w}.jsonl`, Array.from({ length: EACH }, (_, i) => JSON.stringify({ topic: 'load', day: '2019-06-16', kind: 'fact', text: `writer ${w} line ${i}` })).join('\n'));
  const codes = await Promise.all(Array.from({ length: WRITERS }, (_, w) => start('tag.js', ['--file', `many-${w}.jsonl`])));
  const rawLines = fs.readFileSync(TAGS, 'utf8').split('\n').filter(Boolean);
  let parsed = 0;
  for (const l of rawLines) { try { JSON.parse(l); parsed++; } catch { /* a torn line */ } }
  all = tags();
  ok(`concurrent appends: ${WRITERS} processes adding ${EACH} tags each lose no line`, codes.every((c) => c === 0) && rawLines.length === before + WRITERS * EACH && parsed === rawLines.length
    && new Set(all.map((t) => t.id)).size === all.length && new Set(all.filter((t) => t.topic === 'load').map((t) => t.text)).size === WRITERS * EACH,
  `exit codes ${codes.join(' ')}; ${rawLines.length} lines (${parsed} parse) where ${before + WRITERS * EACH} were expected; ${new Set(all.map((t) => t.id)).size} distinct ids`);

  // ---- from a worktree
  r = run('tag.js', ['jane-doe', '2019-06-12', 'Tagged from a worktree.', '--kind', 'said', '--match', 'wonderful'], { cwd: WORKTREE });
  ok('a tag added from a worktree goes to the main checkout\'s file', r.code === 0 && tags().some((t) => t.text === 'Tagged from a worktree.') && !fs.existsSync(path.join(WORKTREE, 'meta', 'tags.jsonl')), r.all);

  // ---- listing and rendering
  r = run('tag.js', ['--list', '--person', 'jane-doe', '--json']);
  let listed = []; try { listed = JSON.parse(r.out); } catch { /* reported below */ }
  ok('list: by person, in day order', r.code === 0 && listed.length === 5 && listed.every((t) => t.person === 'jane-doe') && listed.map((t) => t.day).join() === [...listed.map((t) => t.day)].sort().join(), r.all);
  r = run('tag.js', ['--list', '--kind', 'compliment']);
  ok('list: by kind, readable', r.code === 0 && /2019-06-12 {2}compliment {2}sam-lee/.test(r.out) && /Praised the heron drawing/.test(r.out) && !/line 3/.test(r.out), r.all);
  r = run('tag.js', ['--list', '--topic', 'load', '--from', '2019-06-16', '--to', '2019-06', '--json']);
  ok('list: by topic and day range', r.code === 0 && JSON.parse(r.out).length === WRITERS * EACH, r.all.slice(0, 400));
  r = run('tag.js', ['--render', 'compliment']);
  ok('render: compliments by year, led by who said it', r.code === 0 && /^## 2019$/m.test(r.out) && /- 2019-06-12: \*\*Sam Lee\*\*: Praised the heron drawing/.test(r.out) && !r.out.includes('sam.lee@'), r.all);
  r = run('tag.js', ['--render', 'want']);
  ok('render: wants by person', r.code === 0 && /^## Jane Doe$/m.test(r.out) && /Wants a cast-iron pan\. "I'd love a cast-iron pan"/.test(r.out), r.all);

  // ---- the dossier as it reads
  r = run('dossier.js', ['jane-doe']);
  ok('dossier: the file as written, then the generated section by year, wants apart', r.code === 0 && r.out.startsWith(JANE.trimEnd()) && r.out.includes('## From the record') && /### 2019\n- 2019-06-12: Moved into the new house\. "We got the keys today! Come see the house" \(Jane Doe, Chat: Jane Doe, 18:02\) — \*Source: _raw\/chat\/export\.json\*/.test(r.out)
    && /### Wants\n- 2019-06-13: Wants a cast-iron pan\./.test(r.out) && r.out.indexOf('### Wants') > r.out.indexOf('Starts at the bakery') && fs.readFileSync(path.join(REPO, 'people', 'jane-doe.md'), 'utf8') === JANE, r.all);
  r = run('dossier.js', ['sam-lee', '--tags-only', '--ids']);
  ok('dossier --tags-only: compliments and meetings under their own headings, masked, ids on request', r.code === 0 && r.out.startsWith('## From the record') && /### Compliments\n- 2019-06-12: Praised/.test(r.out) && /### Met\n- 2019-06-15: Came out to the lake\. \(no record; noted by agent, \d{4}-\d{2}-\d{2}\) \[[a-z0-9]+-[a-z0-9]{4}\]/.test(r.out) && !r.out.includes('sam.lee@') && !r.out.includes('Janet'), r.all);
  r = run('dossier.js', ['pat-kim']);
  ok('dossier: someone with no tags prints as their file, byte for byte', r.code === 0 && r.out === fs.readFileSync(path.join(REPO, 'people', 'pat-kim.md'), 'utf8'), r.all);

  // ---- the other readers
  r = run('source-dump.js', ['2019-06', '--days']);
  ok('dump: a tag is printed under the message it rests on, and one with no record at the top of its day', r.code === 0 && /18:02 Jane Doe: We got the keys today![\s\S]*?\n {2}> tag \(jane-doe, event\): Moved into the new house\. "We got the keys/.test(r.out) && /## 2019-06-15 Sat[^\n]*(\n\([^\n]*)*\n> tag \(sam-lee, met\): Came out to the lake\./.test(r.out), r.all.slice(0, 3000));
  r = run('source-dump.js', ['2019-06-12', '--days-only', '--no-context']);
  ok('dump --days-only: the tag goes under its conversation\'s day line and says which message', r.code === 0 && /\*\*Chat: Jane Doe\*\*[^\n]*\n {2}> tag \(jane-doe, event\) on 18:02 "We got the keys today!/.test(r.out) && /\n> tag \(beliefs, position\): Thinks every house/.test(r.out), r.all);
  r = run('source-dump.js', ['2019-06', '--days', '--no-tags']);
  ok('dump --no-tags leaves them out', r.code === 0 && !r.out.includes('> tag') && r.out.includes('We got the keys today!'), r.all.slice(0, 600));

  const probe = spawnSync(process.execPath, ['-e', `
    const { archiveChunks } = require(${JSON.stringify(path.join(SCRIPTS, 'lib', 'archive-chunks.js'))});
    const { DATA } = require(${JSON.stringify(path.join(SCRIPTS, 'lib', 'paths.js'))});
    const hit = archiveChunks(DATA).filter((c) => c.kind === 'person' && c.file === 'people/jane-doe.md' && c.text.includes('Moved into the new house'));
    console.log(JSON.stringify(hit.map((c) => ({ title: c.title, line: c.line }))));`], { cwd: REPO, env, encoding: 'utf8' });
  let chunks = []; try { chunks = JSON.parse(probe.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
  ok('search index: a tag is in a passage of its person\'s dossier (the passages only; nothing is embedded here)', probe.status === 0 && chunks.length === 1 && chunks[0].title === 'Dossier: Jane Doe', `${probe.stdout}${probe.stderr}`);

  r = run('mcp-archive.js', [], { input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_archive', arguments: { path: 'people/jane-doe.md' } } })}\n` });
  let reply = ''; try { reply = JSON.parse(r.out.trim().split('\n').pop()).result.content[0].text; } catch { /* reported below */ }
  ok('MCP read_archive gives a dossier as it reads', reply.includes('Written by hand.') && reply.includes('## From the record') && reply.includes('Moved into the new house.'), r.all.slice(0, 1500));

  const page = spawnSync(process.execPath, ['-e', `
    const viewer = require(${JSON.stringify(path.join(SCRIPTS, '..', 'ui', 'index.js'))});
    const p = viewer.createStore(process.cwd()).person('jane-doe', {});
    console.log(JSON.stringify({ md: p.md, record: p.record }));
    process.exit(0);`], { cwd: REPO, env, encoding: 'utf8' });
  let person = {}; try { person = JSON.parse(page.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
  ok('viewer: the person page gets the file and, apart from it, the generated section', page.status === 0 && person.md === JANE && /^## From the record/.test(person.record || '') && person.record.includes('- 2019-06-12: Moved into the new house.'), `${page.stdout}${page.stderr}`);

  // ---- dropping and renaming
  const stray = tags().find((t) => t.text === 'Tagged from a worktree.');
  r = run('tag.js', ['--drop', stray.id, 'that was about someone else']);
  const after = run('tag.js', ['--list', '--person', 'jane-doe', '--json']), withDropped = run('tag.js', ['--list', '--person', 'jane-doe', '--dropped']);
  ok('drop: the tag leaves every reading and stays in the file with the reason', r.code === 0 && JSON.parse(after.out).length === 4 && !run('dossier.js', ['jane-doe']).out.includes('Tagged from a worktree') && /dropped: that was about someone else/.test(withDropped.out)
    && run('tag.js', ['--drop', 'no-such', 'why']).code === 1, r.all + withDropped.all);
  const sams = tags().filter((t) => t.person === 'sam-lee').length;
  r = run('tag.js', ['--rename', 'sam-lee', 'samuel-lee']);
  all = tags();
  ok('rename: every tag on one person moves to the other', r.code === 0 && sams === 3 && all.filter((t) => t.person === 'samuel-lee').length === 3 && !all.some((t) => t.person === 'sam-lee') && run('dossier.js', ['samuel-lee']).out.includes('### Compliments'), r.all);

  // ---- the export read again: a message in front (every id moves by one) and the cast-iron pan gone
  const next = [{ at: '2019-06-11T08:00:00Z', with: 'Jane Doe', from: 'Me', text: 'Any news on the house?' }, ...MESSAGES.filter((m) => !/cast-iron/.test(m.text))];
  write('_raw/chat/export.json', JSON.stringify(next, null, 1));
  r = run('run-source.js', ['chat']);
  ok('the export is read again with its ids shifted', r.code === 0, r.all);
  const anchored = tags().filter((t) => t.record && !t.dropped).length;
  const snapshot = fs.readFileSync(TAGS, 'utf8');
  r = run('tag.js', ['--check', '--dry']);
  // (the bakery message, behind both changes, is at the place it had: its tag stays as it is)
  ok('check --dry: says what moved and what is lost, and writes nothing', r.code === 1 && new RegExp(`1 where they were, ${anchored - 2} to re-anchor, 1 lost`).test(r.out) && /lost [a-z0-9-]+ \(jane-doe, 2019-06-13\)/.test(r.out) && fs.readFileSync(TAGS, 'utf8') === snapshot, r.all);
  r = run('dossier.js', ['jane-doe']);
  ok('before re-anchoring, a moved record is still found for the dossier and the lost one is said to be gone', /Moved into the new house\.[^\n]*\(Jane Doe, Chat: Jane Doe, 18:02\)/.test(r.out) && /Wants a cast-iron pan\.[^\n]*\(its chat record is not in the store now\)/.test(r.out), r.all);
  r = run('tag.js', ['--check']);
  all = tags();
  ok('check: re-anchors by time and text the tags whose ids moved, and reports the one whose record is gone', r.code === 1 && new RegExp(`${anchored - 2} re-anchored, 1 lost`).test(r.out) && all.find((t) => t.id === first.id).record.id === '1' && all.find((t) => t.kind === 'compliment').record.id === '4' && all.find((t) => t.kind === 'want').record.id === '4'
    && all.length === snapshot.split('\n').filter(Boolean).length, r.all);
  r = run('tag.js', ['--check']);
  ok('check again: everything found is where the tags say', r.code === 1 && new RegExp(`${anchored - 1} where they were, 0 re-anchored, 1 lost`).test(r.out), r.all);
}

main().catch((e) => { failed++; console.log(`FAIL  the check itself broke\n      ${e.stack}`); }).finally(() => {
  if (process.argv.includes('--keep')) console.log(`(the made-up archive is kept in ${ROOT})`);
  else { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { console.log(`(could not remove ${ROOT})`); } }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
