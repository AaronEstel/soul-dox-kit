// Tags: one piece of the archive marked as being about someone or something, with an optional comment. A dossier
// used to be sentences an agent wrote after reading a month: the sentence lost its link to the message it came
// from, a correction had to be made wherever the fact was copied, and making the dossier again meant searching
// everything. A tag keeps the link. It names a person (a dossier slug) or a topic, the day, the record it rests
// on and the exact words quoted from it, and what is generated from tags (a dossier's "From the record" section,
// the list of compliments, what someone said they want) is made when it is read, like a day's generated lines.
// Tags are editorial: written when something is worth a line in a dossier or a list, not for every mention.
//
// Stored in <archive>/meta/tags.jsonl, the main checkout's also from a worktree (as meta/questions.md is). One
// JSON object per line:
//
//   { "id": "t1x2ab-9f3k", "kind": "event", "person": "jane-doe", "day": "2019-06-12",
//     "record": { "plugin": "messenger", "id": "inbox/janedoe_1/message_1.json:41",
//                 "time": "2019-06-12T18:02:33.000Z", "text": "we got the keys today! come see it" },
//     "quote": "we got the keys today", "text": "Moved into the house on Elm Street.", "by": "agent",
//     "at": "2026-11-21T14:03:11.000Z" }
//
//   kind     an open, lowercase word; KINDS below are the ones documented (docs/tags.md)
//   person   a dossier slug; topic: a short lowercase word for lists not about a person. At least one of the two.
//   day      the owner's local day it belongs to
//   record   the store record it rests on, kept the way a reader comment keeps its Record (lib/comments.js): the
//            plugin, the record's id, its time (UTC; a date alone for a record with only a day) and how its text
//            starts, masked. Ids that are positions in an export move when a newer export arrives, so a record is
//            taken by its id only while its time and text still match, and is otherwise looked for by plugin, time
//            and text (locate(); `tag.js --check` writes the new id down). A tag without one is unanchored: a fact
//            the owner told an agent, a note about a day.
//   quote    exact words from that record. add refuses a quote the record's text doesn't hold, so a quote in a
//            tag is known to be verbatim (apart from masking, below).
//   text     the comment: a sentence in the dossier's voice
//   by, at   who wrote it and when (ISO)
//   dropped  { why, by, at } on a tag taken back with `tag.js --drop`: no reader shows it, and the reason stays
//
// Adding a tag appends one line with a single write, so several agents can add at once without losing each
// other's lines. Dropping, renaming and re-anchoring rewrite the file (rare, and one process's job); lines that
// aren't tags or can't be parsed are written back as they were.
//
// What an agent quotes from is the dump, which is masked (identifiers, former names), so the words are looked for
// in a record's text as the export has it and as the dump shows it, and the comment and quote are masked before
// they are written and again when rendered, like any generated line: a new masking rule reaches them too.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA, MAIN } = require('./paths');

const TAGS_REL = 'meta/tags.jsonl';
const KINDS = {
  fact: 'something true about a person: a job, a move, a diagnosis',
  event: 'something that happened involving them',
  quote: 'their words worth keeping',
  said: 'what the owner or someone else said about them',
  want: 'something they said they want, like or need',
  met: 'the owner saw them in person',
  compliment: 'praise of the owner; the person is who said it',
  position: 'the owner\'s stated view on something; goes with a topic',
};
// Kinds that read as lists of their own, under a small heading at the end of a dossier's generated section,
// rather than as part of its chronology
const OWN_LISTS = { want: 'Wants', compliment: 'Compliments', met: 'Met' };
const SECTION = '## From the record';
const WORD = /^[a-z][a-z0-9-]*$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// lib/plugins.js (masking, a record's text), the store and lib/comments.js are loaded when first needed: listing
// tags needs none of them
const P = () => require('./plugins');
const S = () => require('./store');
const C = () => require('./comments');

const file = (root = MAIN) => path.join(root, TAGS_REL);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// a refusal has a reason to show, not a stack
const refuse = (message) => Object.assign(new Error(message), { refused: true });

// ---------------------------------------------------------------------------------------------- the file
// Every line of the file: { raw, tag } (tag: null for a line that isn't one)
function lines(root = MAIN) {
  let text;
  try { text = fs.readFileSync(file(root), 'utf8'); } catch { return []; }
  return text.split('\n').filter((l) => l.trim()).map((raw) => {
    let tag = null;
    try { const t = JSON.parse(raw); if (t && typeof t === 'object' && t.id && t.day && (t.person || t.topic)) tag = t; } catch { /* not a tag: kept as it is */ }
    return { raw: raw.replace(/\r$/, ''), tag };
  });
}

// The tags, in the order they were written. Read again only when the file changed (the viewer and the MCP server
// stay up for hours). dropped: also the ones taken back.
let cache = null;
function load(root = MAIN, { dropped = false } = {}) {
  const f = file(root);
  let stamp = '-';
  try { const st = fs.statSync(f); stamp = `${st.size}:${st.mtimeMs}`; } catch { /* no tags yet */ }
  if (!cache || cache.file !== f || cache.stamp !== stamp) cache = { file: f, stamp, tags: lines(root).map((l) => l.tag).filter(Boolean) };
  return dropped ? cache.tags : cache.tags.filter((t) => !t.dropped);
}

// Short, and unique between writers that never see each other's: the second it was made and four random
// characters; `taken` keeps one process's own from colliding.
function newId(taken) {
  for (;;) {
    const id = `${Math.floor(Date.now() / 1000).toString(36)}-${crypto.randomBytes(3).readUIntBE(0, 3).toString(36).padStart(4, '0').slice(-4)}`;
    if (!taken.has(id)) { taken.add(id); return id; }
  }
}

// Appends tags (as prepare() gives them); returns them with their id and time. One appendFileSync per tag: the
// file is opened for appending and the line written in one call, so two processes adding at once both keep their
// lines. Nothing is read and written back here.
function add(root, items) {
  const f = file(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const taken = new Set(load(root, { dropped: true }).map((t) => t.id));
  // a file someone edited may not end with a line break; the new line must still start on its own row
  let lead = '';
  try { const st = fs.statSync(f); if (st.size) { const fd = fs.openSync(f, 'r'), b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, st.size - 1); fs.closeSync(fd); if (b[0] !== 10) lead = '\n'; } } catch { /* a new file */ }
  return items.map((it) => {
    const tag = { id: newId(taken), ...it, by: it.by || 'agent', at: new Date().toISOString() };
    fs.appendFileSync(f, `${lead}${JSON.stringify(tag)}\n`);
    lead = '';
    return tag;
  });
}

// Rewrites the file with fn(tag) applied to each tag: fn returns a changed copy, or nothing to leave the line as
// it is. -> the changed tags. If the file grew while this was at work (someone appended), it starts over, so an
// added line is not written away.
function rewrite(root, fn) {
  const f = file(root);
  for (let round = 0; ; round++) {
    let size = 0;
    try { size = fs.statSync(f).size; } catch { return []; }
    const changed = [];
    const out = lines(root).map(({ raw, tag }) => {
      const next = tag ? fn(tag) : null;
      if (!next) return raw;
      changed.push(next);
      return JSON.stringify(next);
    });
    if (!changed.length) return [];
    if (fs.statSync(f).size !== size && round < 5) continue;
    const tmp = `${f}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${out.join('\n')}\n`);
    fs.renameSync(tmp, f);
    cache = null;
    return changed;
  }
}

// Takes a tag back. It stays in the file with the reason, so a later pass can see it was tagged and why not.
function drop(root, id, why, by = 'agent') {
  const done = rewrite(root, (t) => (t.id === id && !t.dropped ? { ...t, dropped: { why: oneLine(why), by, at: new Date().toISOString() } } : null));
  return done[0] || null;
}

// Every tag on one person moves to another slug (two dossiers that turned out to be one person). -> how many
function rename(root, from, to) {
  if (!SLUG.test(to)) throw refuse(`"${to}" is not a dossier slug (lowercase words joined by hyphens)`);
  return rewrite(root, (t) => (t.person === from ? { ...t, person: to } : null)).length;
}

// Tags by person, topic, kind and day range (from and to: YYYY, YYYY-MM or YYYY-MM-DD, both inclusive), in day order
function find(tags, { person = null, topic = null, kind = null, from = null, to = null } = {}) {
  return tags.filter((t) => (!person || t.person === person) && (!topic || t.topic === topic) && (!kind || t.kind === kind)
    && (!from || t.day >= String(from)) && (!to || t.day.slice(0, String(to).length) <= String(to))).sort(inOrder);
}
const when = (t) => (t.record && t.record.time) || '';
const inOrder = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

// ---------------------------------------------------------------------------------------------- people
// The people a tag can name: every dossier (people/<slug>.md) and every entry of meta/aliases.json, in this
// checkout and the main one (a worktree may hold a dossier the main checkout doesn't have yet).
// -> { slugs: Set, names: Map(lowercased name or handle -> Set of slugs), title(slug) }
const cleanName = (name) => name.replace(/\s*\([^)]*\)/g, '').replace(/\s*"[^"]*"/g, '').replace(/\s+/g, ' ').trim();
// (What is remembered of the people and of the store's records is let go after a minute: the viewer and the MCP
// server stay up while dossiers are written and exports re-read.)
let peopleKnown = null, remembered = 0;
function forget() {
  if (Date.now() - remembered < 60e3) return;
  peopleKnown = null; plugins = null; dayCache.clear();
  remembered = Date.now();
}
function people() {
  forget();
  if (peopleKnown) return peopleKnown;
  const roots = [...new Set([DATA, MAIN])];
  const slugs = new Set(), names = new Map(), canonical = new Map(), files = new Map();
  const name = (n, slug) => { const k = oneLine(n).toLowerCase(); if (k) (names.get(k) || names.set(k, new Set()).get(k)).add(slug); };
  for (const root of roots) {
    try { for (const f of fs.readdirSync(path.join(root, 'people'))) if (f.endsWith('.md') && !files.has(f.slice(0, -3))) { slugs.add(f.slice(0, -3)); files.set(f.slice(0, -3), path.join(root, 'people', f)); } } catch { /* no dossiers */ }
    try {
      for (const [slug, e] of Object.entries(JSON.parse(fs.readFileSync(path.join(root, 'meta', 'aliases.json'), 'utf8')))) {
        slugs.add(slug);
        if (e.canonical) { name(e.canonical, slug); if (!canonical.has(slug)) canonical.set(slug, e.canonical); }
        for (const a of e.aliases || []) if (a.name) name(a.name, slug);
      }
    } catch { /* no aliases */ }
  }
  // a dossier's own title, read only when someone is asked for by it
  const titles = new Map();
  const title = (slug) => {
    if (!titles.has(slug)) {
      let t = null;
      try { const m = fs.readFileSync(files.get(slug), 'utf8').match(/^#\s+(.+)$/m); t = m ? cleanName(m[1]) : null; } catch { /* no file */ }
      titles.set(slug, t);
    }
    return titles.get(slug);
  };
  return (peopleKnown = { slugs, names, file: (slug) => files.get(slug) || null, title, display: (slug) => title(slug) || canonical.get(slug) || slug });
}

// A person as given (a slug, a canonical name, a handle or other alias, a dossier's title) -> the dossier slug.
// allowNew: a slug nobody has yet is taken as it is (someone tagged before their dossier is written).
function resolvePerson(arg, { allowNew = false } = {}) {
  const s = oneLine(arg), k = s.toLowerCase(), known = people();
  if (!s) throw refuse('no person given');
  if (known.slugs.has(k)) return k;
  const several = (set, what) => refuse(`"${s}" is ${what} of ${set.size} people (${[...set].sort().join(', ')}): give the slug`);
  const named = known.names.get(k);
  if (named && named.size === 1) return [...named][0];
  if (named) throw several(named, 'a name');
  const titled = new Set([...known.slugs].filter((slug) => (known.title(slug) || '').toLowerCase() === k));
  if (titled.size === 1) return [...titled][0];
  if (titled.size) throw several(titled, 'the title');
  const slugged = k.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (known.slugs.has(slugged)) return slugged;
  if (allowNew) {
    if (!SLUG.test(s)) throw refuse(`"${s}" is not a dossier slug (lowercase words joined by hyphens), which a new person needs`);
    return s;
  }
  const first = slugged.split('-')[0];
  const near = first.length >= 3 ? [...known.slugs].filter((x) => x.split('-').includes(first)).sort().slice(0, 6) : [];
  throw refuse(`no dossier or alias for "${s}"${near.length ? ` (near: ${near.join(', ')})` : ''}: add --new ("new": true) to tag someone who has no dossier yet, or --topic for a list that isn't about a person`);
}

// ---------------------------------------------------------------------------------------------- records
// Words are compared without case, with any run of white space as one space, and with curly quotes as straight
// ones: an agent retypes what it read, and exports differ in which quotes they keep.
const norm = (s) => String(s ?? '').replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'").replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();

// A day's records that readers show (shadowed ones aside), each with its text as readers print it.
// only: a Set of plugin ids or families to look in.
const dayCache = new Map();
function pluginDay(plugin, day) {
  forget();
  const key = `${plugin}\n${day}`;
  if (!dayCache.has(key)) dayCache.set(key, S().dayRecords(plugin, day).map((r) => ({ plugin, r, raw: P().recordText(r) })));
  return dayCache.get(key);
}
let plugins = null;
const pluginOf = (id) => (plugins ||= P().findPlugins()).get(id) || {};
function dayRecords(day, only = null) {
  const ids = S().all('SELECT DISTINCT plugin FROM records WHERE day = ? ORDER BY plugin', day).map((x) => x.plugin)
    .filter((id) => !only || only.has(id) || only.has(pluginOf(id).family));
  return ids.flatMap((id) => pluginDay(id, day)).filter((c) => !c.r.shadowed);
}
// both of a record's readings: as the export has it, and masked as the dump prints it
const holds = (c, needle) => norm(c.raw).includes(needle) || norm(c.shown ??= P().scrub(c.raw)).includes(needle);

const timeOf = (r) => (Number.isFinite(r.time) ? r.time : r.day);
const clock = (r) => (Number.isFinite(r.time) ? require('./local-time').localStamp(r.time).time : null);
// A record in a few words, for a list to choose from
const told = (c, around = null) => {
  const shown = oneLine(c.shown ??= P().scrub(c.raw));
  let at = 0;
  if (around) { const i = shown.toLowerCase().indexOf(around); if (i > 60) at = i - 40; }
  return `${c.plugin}${clock(c.r) ? ` ${clock(c.r)}` : ''}${c.r.thread ? ` ${P().scrub(c.r.thread)}` : ''}${c.r.author ? ` · ${P().scrub(c.r.author)}` : ''}: ${at ? '…' : ''}${shown.slice(at, at + 220)}${shown.length > at + 220 ? '…' : ''}`;
};
// The record nearest to some words that none holds: the one sharing most of their longer words, cut where the
// first of those comes
function nearest(cands, words) {
  const tokens = [...new Set(norm(words).match(/[\p{L}\p{N}']{3,}/gu) || [])];
  let best = null, score = 0, first = null;
  for (const c of cands) {
    const hay = norm(c.raw);
    const hit = tokens.filter((w) => hay.includes(w));
    if (hit.length > score) { best = c; score = hit.length; first = hit[0]; }
  }
  return best ? `The nearest text (${score} of its ${tokens.length} words):\n    ${told(best, first)}` : 'No record there shares a word with it.';
}

// A record as a tag keeps it (lib/comments.js keeps a comment's the same way)
const anchorOf = (c) => ({ plugin: c.plugin, id: String(c.r.id), time: C().timeOut(timeOf(c.r)), text: C().snippet(C().recordWords(c.r, c.raw)) });

// Finds the one record of a day whose text holds `match` (or, without it, the quote), and checks that it holds
// the quote. -> { record: what the tag keeps, found: { plugin, r, raw } }. Refuses when no record or several do.
function anchor({ day, match = null, quote = null, only = null }) {
  const words = match || quote, needle = norm(words);
  if (needle.length < 3) throw refuse('the words to find the record by are too short');
  const cands = dayRecords(day, only);
  const where = `${day}${only ? ` in ${[...only].join(', ')}` : ''}`;
  if (!cands.length) throw refuse(`the store has no records on ${where}`);
  // as the exports have them first: masking a whole day's records is only worth it when none holds the words
  let hits = cands.filter((c) => norm(c.raw).includes(needle));
  if (!hits.length) hits = cands.filter((c) => holds(c, needle));
  if (!hits.length) throw refuse(`no record on ${where} holds ${JSON.stringify(oneLine(words))}. ${nearest(cands, words)}`);
  if (hits.length > 1) throw refuse(`${hits.length} records on ${where} hold ${JSON.stringify(oneLine(words))}; give more of the words${only ? '' : ', or --plugin ("plugin")'}:\n${hits.slice(0, 8).map((c) => `    ${told(c, needle)}`).join('\n')}${hits.length > 8 ? `\n    … and ${hits.length - 8} more` : ''}`);
  const found = hits[0];
  if (quote && match && !holds(found, norm(quote))) {
    // (often the words are a neighbouring message's: a quote rests on one record)
    const others = cands.filter((c) => c !== found && holds(c, norm(quote)));
    throw refuse(`the quote is not in that record's text, so it isn't verbatim. The record reads:\n    ${told(found)}${others.length ? `\n  ${others.length === 1 ? 'Another record of that day holds' : `${others.length} other records of that day hold`} the quote (match ${others.length === 1 ? 'it' : 'one of them'} instead):\n${others.slice(0, 4).map((c) => `    ${told(c, norm(quote))}`).join('\n')}` : ''}`);
  }
  return { record: anchorOf(found), found };
}

// The record a tag rests on, as the store has it now. By its id while its time and text still fit, else by its
// plugin, time and text (lib/comments.js resolveRecord), on the tag's day or, for a record with a clock time, the
// day either side (the owner's zone for that date may have been corrected since).
// -> { plugin, r, raw, how: 'id' | 'content' } or null
function locate(tag) {
  const t = tag.record;
  if (!t || !t.plugin) return null;
  const time = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(t.time || '') ? Date.parse(t.time) : t.time || null;
  const rec = { plugin: t.plugin, id: t.id, time, text: t.text || '' };
  const shift = (n) => new Date(Date.parse(`${tag.day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
  for (const day of Number.isFinite(time) ? [tag.day, shift(-1), shift(1)] : [tag.day]) {
    const rs = pluginDay(t.plugin, day);
    const hit = C().resolveRecord(rec, rs.map((c) => ({ plugin: c.plugin, id: c.r.id, time: timeOf(c.r), text: C().recordWords(c.r, c.raw) })), (id) => pluginOf(id).identity === 'content');
    if (hit) return { ...rs[hit.index], how: hit.how };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------- making a tag
// What was asked for ({ person, topic, day, text, kind, match, quote, plugin, by, new, unanchored }) as the tag
// to append, checked: the person resolved to a slug, the record found and the quote verified in it. Throws a
// refusal that says why. -> { tag, found: the record's { plugin, r, raw } or null, notes: [things worth saying] }
function prepare(input, { root = MAIN } = {}) {
  const notes = [];
  const kind = oneLine(input.kind || 'fact').toLowerCase();
  if (!WORD.test(kind)) throw refuse(`"${input.kind}" is not a kind (one lowercase word: ${Object.keys(KINDS).join(', ')}, or one of your own)`);
  const day = oneLine(input.day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw refuse(`needs a day (YYYY-MM-DD), got "${input.day ?? ''}"`);
  const topic = input.topic ? oneLine(input.topic).toLowerCase() : null;
  if (topic && !WORD.test(topic)) throw refuse(`"${input.topic}" is not a topic (one short lowercase word: beliefs, health, house)`);
  if (!input.person && !topic) throw refuse('needs a person or a topic');
  const person = input.person ? resolvePerson(input.person, { allowNew: Boolean(input.new) }) : null;
  const text = P().scrub(oneLine(input.text));
  let quote = oneLine(input.quote);
  if (!text && !quote) throw refuse('needs a comment or a quote');
  const existing = load(root);
  if (!KINDS[kind] && !existing.some((t) => t.kind === kind)) notes.push(`"${kind}" is a new kind (the usual ones: ${Object.keys(KINDS).join(', ')})`);
  if (person && !people().file(person)) notes.push(`${person} has no dossier file yet (people/${person}.md)`);

  let record = null, found = null;
  if (input.match || (quote && !input.unanchored)) {
    const only = input.plugin ? new Set(String(input.plugin).split(',').map((x) => x.trim()).filter(Boolean)) : null;
    ({ record, found } = anchor({ day, match: input.match ? String(input.match) : null, quote: quote || null, only }));
  } else if (quote) notes.push('the quote rests on no record, so nothing vouches for its words');
  // the quote is kept as the dump shows it: no identifier or former name is written into the file
  if (quote) quote = P().scrub(quote);

  const tag = { kind, ...(person ? { person } : {}), ...(topic ? { topic } : {}), day, ...(record ? { record } : {}), ...(quote ? { quote } : {}), ...(text ? { text } : {}), by: oneLine(input.by) || 'agent' };
  const same = (t) => t.kind === kind && (t.person || null) === person && (t.topic || null) === topic && t.day === day
    && norm(t.text) === norm(text) && norm(t.quote) === norm(quote) && (t.record ? `${t.record.plugin}\n${t.record.id}` : '') === (record ? `${record.plugin}\n${record.id}` : '');
  const twin = existing.find(same);
  if (twin) throw refuse(`already tagged (${twin.id}, by ${twin.by})`);
  return { tag, found, notes };
}

// ---------------------------------------------------------------------------------------------- reading tags
const mask = (s) => P().scrub(s).toWellFormed();
const who = (t) => [t.person, t.topic].filter(Boolean).join('/');
const quoted = (t) => (t.quote ? `"${oneLine(t.quote)}"` : '');
const said = (t) => [oneLine(t.text), quoted(t)].filter(Boolean).join(' ');

// Where a tag came from, for the end of its line: the conversation (or the day line's label) with the time, and
// the citation as the day's own lines give it. A record whose line someone summarized still has its generated
// line in the store, which is where the label and the citation are read from.
function origin(tag) {
  if (!tag.record) return { label: null, cite: null, note: `no record; noted by ${tag.by}, ${String(tag.at).slice(0, 10)}` };
  const at = locate(tag);
  if (!at) return { label: null, cite: null, note: `its ${tag.record.plugin} record is not in the store now` };
  const { r } = at;
  let label = r.thread || null, cite = null;
  try {
    const rows = S().all('SELECT line FROM gen WHERE plugin = ? AND day = ? ORDER BY n', at.plugin, P().dayOf(r)).map((x) => x.line);
    const labelOf = (l) => (l.match(/^- (?:\[\d{1,2}:\d{2}\] )?\*\*([^*]+)\*\*/) || [])[1] || null;
    const citeOf = (l) => (l.match(/\*Source: [^*]+\*\s*$/) || [null])[0];
    const mine = label ? rows.filter((l) => labelOf(l) === P().scrub(label)) : rows.filter((l) => (citeOf(l) || '').includes(path.posix.basename(r.ref.file)));
    if (!label && new Set(mine.map(labelOf)).size === 1) label = labelOf(mine[0]);
    if (mine.length) cite = citeOf(mine[0]);
  } catch { /* the lines aren't made yet: the record's own file is cited */ }
  const time = clock(r);
  // who said the words, when the tag quotes them: a quote in someone's dossier is as often about them as by them
  const who = tag.quote && r.author ? `${P().scrub(r.author)}, ` : '';
  return { label: `${who}${label || pluginOf(at.plugin).name || at.plugin}${time ? `, ${time}` : ''}`, cite: (cite || `*Source: ${r.ref.file}*`).trim(), note: null };
}

// One tag as a line of Markdown: "- 2019-06-12: the comment "the quote" (Jane Doe, Messenger: Jane Doe, 14:02), the speaker given when there is a quote — *Source: …*"
// lead: what to put before the comment instead of nothing (a speaker's name); ids: the tag's id at the end
function line(tag, { lead = '', ids = false } = {}) {
  const o = origin(tag);
  return mask(`- ${tag.day}: ${lead}${said(tag)}${o.label ? ` (${o.label})` : ''}${o.note ? ` (${o.note})` : ''}${o.cite ? ` — ${o.cite}` : ''}${ids ? ` [${tag.id}]` : ''}`);
}

// The generated part of a dossier: the person's tags by year in day order, then the kinds that are lists of
// their own. '' for someone with no tags.
function dossierSection(slug, { root = MAIN, ids = false } = {}) {
  const mine = find(load(root), { person: slug });
  if (!mine.length) return '';
  const out = [SECTION, '', `*${mine.length} tagged item${mine.length === 1 ? '' : 's'}, generated from ${TAGS_REL} whenever this is read; not part of the file (the kit's tag.js adds and drops them).*`];
  let year = null;
  for (const t of mine.filter((x) => !OWN_LISTS[x.kind])) {
    if (t.day.slice(0, 4) !== year) { year = t.day.slice(0, 4); out.push('', `### ${year}`); }
    out.push(line(t, { ids }));
  }
  for (const [kind, heading] of Object.entries(OWN_LISTS)) {
    const list = mine.filter((x) => x.kind === kind);
    if (list.length) out.push('', `### ${heading}`, ...list.map((t) => line(t, { ids })));
  }
  return `${out.join('\n')}\n`;
}

// A dossier as it reads: the hand-written file, then the generated section. The file is never written by this.
// null when there is neither a file nor a tag; someone tagged before their dossier is written gets a bare title.
function dossier(slug, { root = MAIN, ids = false } = {}) {
  let text = null;
  for (const dir of [...new Set([DATA, MAIN])]) { try { text = fs.readFileSync(path.join(dir, 'people', `${slug}.md`), 'utf8'); break; } catch { /* not in this checkout */ } }
  const section = dossierSection(slug, { root, ids });
  if (!section) return text;
  return `${text == null ? `# ${people().display(slug)}\n\n*(no dossier file yet: people/${slug}.md)*` : text.trimEnd()}\n\n${section}`;
}

// The people with tags and no dossier file, for readers that list dossiers by their files
const withoutFile = (root = MAIN) => [...new Set(load(root).map((t) => t.person).filter(Boolean))].filter((slug) => !people().file(slug)).sort();

// A kind as a Markdown list. Wants are grouped by person, positions by topic, everything else by year (a
// compliment led by who said it). -> '' when there are none
function render(kind, { root = MAIN, topic = null, person = null, from = null, to = null, ids = false } = {}) {
  const mine = find(load(root), { kind, topic, person, from, to });
  if (!mine.length) return '';
  const name = (slug) => people().display(slug);
  const groupOf = kind === 'want' ? (t) => (t.person ? name(t.person) : t.topic) : kind === 'position' ? (t) => t.topic || name(t.person) : (t) => t.day.slice(0, 4);
  const lead = kind === 'want' || !mine.some((t) => t.person) ? () => '' : (t) => (t.person ? `**${name(t.person)}**: ` : '');
  const groups = new Map();
  for (const t of mine) { const g = groupOf(t); (groups.get(g) || groups.set(g, []).get(g)).push(t); }
  const out = [`# ${kind}${topic ? ` (${topic})` : ''}${person ? `: ${name(person)}` : ''}`];
  for (const g of [...groups.keys()].sort()) out.push('', `## ${g}`, ...groups.get(g).map((t) => line(t, { lead: lead(t), ids })));
  return `${out.join('\n')}\n`;
}

// A tag on one row for a dump: "tag (jane-doe, event): the comment "the quote""
// about: what to say it rests on when that isn't plain from where the row is printed
const brief = (tag, about = '') => mask(`tag (${who(tag)}, ${tag.kind})${about ? ` ${about}` : ''}: ${said(tag)}`);
// the record a tag rests on in a few words: 'on 14:02 "see you at six then"'
function aboutText(tag) {
  const t = tag.record;
  if (!t) return '';
  const ms = /T/.test(t.time || '') ? Date.parse(t.time) : NaN;
  return `on ${[Number.isFinite(ms) ? require('./local-time').localStamp(ms).time : null, t.text ? `"${t.text.slice(0, 50)}${t.text.length > 50 ? '…' : ''}"` : null].filter(Boolean).join(' ') || `a ${t.plugin} record`}`;
}

// ---------------------------------------------------------------------------------------------- checking
// Goes over every tag: its record is where its id says (ok), was found again by its time and text under another
// id or day (moved: the tag is rewritten to say where, unless dry), or is not in the store (lost). A quote its
// record no longer holds and a person with neither dossier nor alias are reported too.
// -> { tags, anchored, ok, moved: [{ tag, to }], lost: [tag], unquoted: [tag], unknown: [tag] }
function check(root = MAIN, { dry = false } = {}) {
  const tags = load(root);
  const out = { tags: tags.length, anchored: 0, ok: 0, moved: [], lost: [], unquoted: [], unknown: [] };
  const fresh = new Map();
  for (const t of tags) {
    if (t.person && !people().slugs.has(t.person)) out.unknown.push(t);
    if (!t.record) continue;
    out.anchored++;
    const at = locate(t);
    if (!at) { out.lost.push(t); continue; }
    const now = anchorOf(at), day = P().dayOf(at.r);
    if (now.id !== String(t.record.id) || day !== t.day) { out.moved.push({ tag: t, to: { ...now, day } }); fresh.set(t.id, { ...t, day, record: now }); } else out.ok++;
    if (t.quote && !holds(at, norm(t.quote))) out.unquoted.push(t);
  }
  if (fresh.size && !dry) rewrite(root, (t) => fresh.get(t.id) || null);
  return out;
}

module.exports = { TAGS_REL, KINDS, OWN_LISTS, SECTION, load, add, drop, rename, find, people, resolvePerson, norm, anchor, locate, prepare, origin, line, dossierSection, dossier, withoutFile, render, brief, aboutText, check };
