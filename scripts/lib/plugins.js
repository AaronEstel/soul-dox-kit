// Source plugins (docs/plugins.md): find them, read their records, check the records, and turn them into daily
// timeline lines and source-dump conversations. Identifiers and former names are masked here, for every plugin.

const fs = require('fs');
const path = require('path');
const { DATA, RAW, KIT } = require('./paths');
const config = require('./config');
const { maskPII } = require('./pii');
const { redactDeadnames } = require('../redact-deadname');
const { transcript, voiceTag, videoTag, caption, isDocument, docText, docTag } = require('./voice');
const { cachedRecords } = require('./store');

// maskPII until nothing changes: one pass can uncover another identifier ("6120 W 100 N": the road number goes
// first, then the house number), which is why a parse used to be followed by redact-pii.js
function scrub(s) {
  let out = maskPII(s);
  for (let i = 0; i < 3; i++) { const again = maskPII(out); if (again === out) break; out = again; }
  return redactDeadnames(out);
}

// Canonical names for platform handles, from meta/aliases.json
function aliasNames() {
  const map = new Map();
  try {
    for (const [slug, e] of Object.entries(JSON.parse(fs.readFileSync(path.join(DATA, 'meta', 'aliases.json'), 'utf8')))) {
      for (const a of e.aliases || []) if (a.name) map.set(`${(a.platform || '').toLowerCase()}|${a.name.toLowerCase()}`, { name: e.canonical || slug, slug });
    }
  } catch { /* no aliases yet */ }
  return map;
}

function context() {
  const names = aliasNames();
  // while a plugin's records are being read for the store, ctx.aliasLog collects what it looked up and got, so
  // the store knows which alias changes would change them (lib/store.js)
  const find = (platform, handle) => {
    const hit = names.get(`${String(platform).toLowerCase()}|${String(handle).trim().toLowerCase()}`) || null;
    if (ctx.aliasLog) ctx.aliasLog.set(`${platform}\u0001${handle}`, hit ? `${hit.name}\u0001${hit.slug}` : '');
    return hit;
  };
  const ctx = {
    RAW, DATA, config, scrub,
    rel: (p) => `_raw/${path.relative(RAW, p).replace(/\\/g, '/')}`,
    aliases: {
      name: (platform, handle) => (find(platform, handle) || {}).name || null,
      slug: (platform, handle) => (find(platform, handle) || {}).slug || null,
    },
  };
  return ctx;
}

// id -> plugin; the data repo's sources/ overrides the kit's
function findPlugins() {
  const out = new Map();
  for (const dir of [path.join(KIT, 'sources'), path.join(DATA, 'sources')]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
      const p = require(path.join(dir, f));
      if (!p || !p.id || typeof p.read !== 'function') throw new Error(`${path.join(dir, f)}: a plugin needs an id and a read()`);
      out.set(p.id, { dedupe: 'label', dump: false, ...p, file: path.join(dir, f) });
    }
  }
  return out;
}

// The Node flags these plugins list that this process was started without and still needs: node:sqlite loads
// without --experimental-sqlite from Node 22.13 on, so there it isn't one.
function missingFlags(plugins) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const builtIn = (f) => f === '--experimental-sqlite' && (major > 22 || (major === 22 && minor >= 13));
  return [...new Set(plugins.flatMap((p) => p.node || []))].filter((f) => !process.execArgv.includes(f) && !builtIn(f));
}

// A plugin that needs Node flags (node:sqlite wants --experimental-sqlite before Node 22.13) can only be read by a process
// started with them. A script that reads every plugin calls this first: if this process lacks any of those flags,
// it runs the same script again with them, waits, and exits with its status.
// `only` narrows it to the plugins the script will read (source-dump.js reads only those with a dump).
function withPluginFlags(only = () => true) {
  const flags = missingFlags([...findPlugins().values()].filter(only));
  if (!flags.length) return;
  const r = require('child_process').spawnSync(process.execPath, [...process.execArgv, ...flags, ...process.argv.slice(1)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

// A record's day and clock time are the owner's at that moment (config.timezones and config.trips, lib/local-time.js)
const { localStamp } = require('./local-time');
const dayOf = (r) => r.day || localStamp(r.time).day;

function check(r, plugin, seen) {
  const where = `${plugin.id} record ${r && r.id}`;
  if (!r || typeof r !== 'object') throw new Error(`${plugin.id}: read() yielded ${r}`);
  if (!r.id) throw new Error(`${plugin.id}: a record has no id`);
  if (seen.has(r.id)) throw new Error(`${where}: id is not unique`);
  seen.add(r.id);
  if (!r.kind) throw new Error(`${where}: no kind`);
  if (!(Number.isFinite(r.time) || /^\d{4}-\d{2}-\d{2}$/.test(r.day || ''))) throw new Error(`${where}: needs a time (UTC ms) or a day (YYYY-MM-DD)`);
  // seconds since 1970 read as milliseconds land in early 1970: said once per plugin, since some files really are dated then
  if (Number.isFinite(r.time) && !r.day && r.time > 0 && r.time < 1e11 && !seen.warned) {
    seen.warned = true;
    console.error(`${where}: time ${r.time} is in ${new Date(r.time).getUTCFullYear()}. If that's wrong, it may be in seconds (it should be UTC milliseconds).`);
  }
  if (!r.ref || !r.ref.file) throw new Error(`${where}: no ref.file`);
  return { source: plugin.id, ...r };
}

function readRecords(plugin, ctx = context()) {
  const seen = new Set();
  return [...plugin.read(ctx)].map((r) => check(r, plugin, seen));
}

// The same records for readers (source-dump.js, the media list), from the copy lib/store.js keeps while
// the export hasn't changed. range: { from, to } in UTC ms narrows them to the months around it; fresh: true
// re-reads the export. These have no `data`; a plugin's own lines() gets its records from readRecords().
const savedRecords = (plugin, ctx, range = {}) => cachedRecords(plugin, ctx, () => readRecords(plugin, ctx), range);

const hhmm = (ms) => localStamp(ms).time;
// a line with no label is just its text (TikTok's lines were written that way)
// A file named for a phone number (Google Voice's "+15551234567 - Placed - ….html") is cited with the middle
// digits masked, as the day files have them; the viewer finds the real file from the masked name.
const citeFile = (file) => String(file).replace(/(^|\/)(\+\d{4})(\d{3,9})(\d{2})(?= - )/g, (m, sep, head, mid, tail) => `${sep}${head}${'•'.repeat(mid.length)}${tail}`);
const format = (l) => (!l.label ? `- ${l.text} — *Source: ${citeFile(l.ref.file)}*` : `- ${Number.isFinite(l.time) ? `[${hhmm(l.time)}] ` : ''}**${l.label}**${l.aside ? ` (${l.aside})` : ''}${l.after || ''}${l.text ? `: ${l.text}` : ''} — *Source: ${citeFile(l.ref.file)}*`);

// A line rollups have corrected still counts as there: a pronoun put in brackets ("[they get]") stands for any
// short run of text, and a verb beside it may have lost its -s, so word-final s is dropped on both sides.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unS = (s) => s.replace(/(\w)(?:es|s)\b/g, '$1');
// A rollup may also have added a summary after the original text (" (her graduation)", " — …"), so the entry cut
// just before such an addition, after its last bracket, is tried as well.
function correctedEntries(existing) {
  const out = [];
  for (const e of existing.split(/\n(?=- (?:\[[^\]\n]*\] )?\*\*)/)) {
    // a line's own [HH:MM] is not a correction: taken as one, "- [18:25] **Blog post (x)**: …" would stand for
    // every other blog post of the day
    const time = (e.match(/^- \[\d{1,2}:\d{2}\] /) || [''])[0];
    const body = e.slice(time.length).split(' — *Source:')[0];
    if (!/\[[^\]\n]*\]/.test(body)) continue;
    const last = body.lastIndexOf(']');
    const cuts = [body];
    for (const m of body.slice(last).matchAll(/ \(| — /g)) cuts.push(body.slice(0, last + m.index));
    for (const c of cuts) out.push(new RegExp(`^${esc(unS(time))}${c.split(/\[[^\]\n]*\]/).map((p) => esc(unS(p))).join('[^\\n]{0,40}?')}`));
  }
  return out;
}

// day -> [{ line, key }], masked
function render(plugin, records, ctx = context()) {
  const byDay = new Map();
  for (const r of records) (byDay.get(dayOf(r)) || byDay.set(dayOf(r), []).get(dayOf(r))).push(r);
  const out = new Map();
  for (const [day, rs] of [...byDay].sort()) {
    const lines = plugin.lines ? plugin.lines(rs, ctx) : rs.map((r) => ({ label: r.thread || r.kind, text: r.text, ref: r.ref }));
    // dedupe 'label' recognizes a line by its label, unless the label comes twice that day: then by the whole line
    const seen = new Map();
    for (const l of lines) seen.set(l.label, (seen.get(l.label) || 0) + 1);
    out.set(day, lines.map((l) => ({ ...keyed(l, seen), src: l })));
  }
  return out;

  function keyed(l, seen) {
    {
      // toWellFormed: half an emoji (text cut at a length) becomes "�", as it does once written to the file
      const line = scrub(format(l)).toWellFormed();
      // 'file': a day that already cites the line's source file has had its lines, however edited since
      const also = (l.seenAs || []).map(scrub);   // other text that, already in the day file, means this line is too
      // replaces(old): the day's line under this label is swapped for this one when it says so (a later snapshot saw more)
      if (l.replaces) return { line, key: `**${scrub(l.label)}**`, replaces: l.replaces, also };
      if (plugin.dedupe === 'file') return { line, key: line.replace(/ — \*Source:.*$/, ''), cites: scrub(`*Source: ${citeFile(l.ref.file)}*`), also };
      return plugin.dedupe === 'line' || seen.get(l.label) > 1 ? { line, key: line.replace(/ — \*Source:.*$/, ''), whole: true, also } : { line, key: `**${scrub(l.label)}**`, also };
    }
  }
}

// For a plugin's present() hook: any day file's text, and whether the timeline's day files cite a file (or a
// folder holding it). These look at the day FILES, what is written down, not at lines generated for a day.
function timelineLookup() {
  const DAILY = path.join(DATA, 'timeline', 'daily');
  const days = new Map();
  let cites = null, folders = null;
  const read = (d) => { if (!days.has(d)) { const f = path.join(DAILY, `${d}.md`); days.set(d, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''); } return days.get(d); };
  const cited = (rel) => {
    if (!cites) {
      cites = new Set();
      for (const f of fs.existsSync(DAILY) ? fs.readdirSync(DAILY) : []) for (const c of citedIn(read(f.slice(0, 10)))) cites.add(c);
    }
    folders ||= [...cites].filter((c) => c.endsWith('/'));
    const r = rel.replace(/^_raw\//, '');
    return cites.has(r) || folders.some((c) => r.startsWith(c));
  };
  return { read, cited, shift: shiftDay };
}
// the files under _raw/ a day file's text cites, without the "_raw/"
function citedIn(text) {
  const out = [];
  for (const m of text.matchAll(/Source: _raw\/([^*]+?)\s*\*/g)) for (const s of m[1].split(/;\s*_raw\//)) out.push(s.trim());
  return out;
}
const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// A day's text with one plugin's lines for that day: each line that isn't there yet goes in above any ## Notes
// (a day with no text gets its heading and ## Events first), and a line a newer one replaces is swapped. Nothing is
// read or written here: `existing` is the day's text so far (null: none), and the result is the text to go on with.
// A line is already there when the text holds its key (its bold label, or the whole line), cites its file (dedupe
// 'file'), holds one of its seenAs texts, matches it apart from a rollup's bracketed corrections, or the plugin's
// own present() says so.
// present(line, { day, read, cited, shift }): a plugin's test for lines its other dedupe can't see (a document
// already cited on another day, a blog post recorded on the day before); look: { read, cited, shift } for it.
// -> { text, added: [line], replaced: [{ old, next }], present }
function mergeLines(existing, day, all, { present: isPresent = null, look = null } = {}) {
  let text = existing;
  let present = 0;
  const replaced = [];
  const lines = all.filter((l) => {
    if (!l.replaces || !text) return true;
    const old = text.split('\n').find((x) => x.startsWith('- ') && x.includes(l.key));
    if (!old) return true;
    present++;
    // replaces(old) says yes (true: this line instead) or gives the line to put there (old, with its counts updated)
    const r = old !== l.line && l.replaces(old);
    const next = typeof r === 'string' ? scrub(r) : r ? l.line : old;
    if (next !== old) { text = text.replace(old, () => next); replaced.push({ old, next }); }
    return false;
  });
  const seen = new Set();
  let corrected = null;
  const fixed = (key) => (corrected ||= text ? correctedEntries(text) : []).some((re) => re.test(unS(key)));
  const added = lines.filter((l) => {
    if ((text && (text.includes(l.key) || (l.cites && text.includes(l.cites)) || (l.also || []).some((a) => text.includes(a)))) || seen.has(l.key) || (l.whole && fixed(l.key))
      || (isPresent && isPresent({ ...l.src, line: l.line }, { day, ...look }))) { present++; return false; }
    seen.add(l.key);
    return true;
  }).map((l) => l.line);
  return { text: addEvents(text, day, added), added, replaced, present };
}
// A day's text with lines put at the end of its events: above any ## Notes, or under a new "# day" and
// "## Events" when the day has no text yet
function addEvents(text, day, lines) {
  if (!lines.length) return text;
  if (!text) return `# ${day}\n\n## Events\n${lines.join('\n')}\n`;
  const at = text.search(/\n## Notes\b/);
  return at < 0 ? `${text.trimEnd()}\n${lines.join('\n')}\n` : `${text.slice(0, at).trimEnd()}\n${lines.join('\n')}\n${text.slice(at)}`;
}

// Writes a plugin's lines into the day files themselves. Nothing does this in the normal run of things any more:
// a day is read with its generated lines merged in (lib/days.js), and the files keep only what someone wrote or
// changed. migrate-local-days.js still needs it, to move a timeline that was written the old way.
// -> { added, replaced, present, created, files, fresh }
function write(byDay, { dry = false, present: isPresent = null } = {}) {
  const DAILY = path.join(DATA, 'timeline', 'daily');
  const look = isPresent ? timelineLookup() : null;
  let added = 0, replaced = 0, present = 0, created = 0, files = 0;
  const fresh = [];
  for (const [day, all] of byDay) {
    const file = path.join(DAILY, `${day}.md`);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const r = mergeLines(existing, day, all, { present: isPresent, look });
    present += r.present; replaced += r.replaced.length;
    fresh.push(...r.replaced.map((x) => `${day} ${x.next} (replacing a line)`), ...r.added.map((l) => `${day} ${l}`));
    if (r.added.length) { added += r.added.length; files++; if (!existing) created++; }
    if (dry || r.text === existing) continue;
    fs.mkdirSync(DAILY, { recursive: true });
    fs.writeFileSync(file, r.text);
  }
  return { added, replaced, present, created, files, fresh };
}

// An attachment as readers show it: a voice note or video with its transcript, a photo with its caption, else
// the attachment's own label or a marker for its type.
const MARK = { photo: '[photo]', image: '[photo]', video: '[video]', video_message: '[video message]', voice: '[voice message]', audio: '[audio]', gif: '[gif]', sticker: '[sticker]', file: '[file]' };
function attachmentTag(a) {
  const fallback = a.label || MARK[a.type] || `[${a.type || 'attachment'}]`;
  if (!a.path) return fallback;
  // a document, whatever its plugin called it (some exports list a PDF among the photos)
  if (isDocument(a.path)) return docTag(a.path, a.label || '[file]');
  if (/^(voice|audio)$/.test(a.type)) return voiceTag(a.path, fallback);
  if (/^video/.test(a.type)) return videoTag(a.path, fallback);
  if (/^(photo|image)$/.test(a.type)) { const c = caption(a.path); return c ? `[photo: "${c}"]` : fallback; }
  return fallback;
}

// A record's whole text for reading: its attachments, its words, and any of its links the words don't contain
function recordText(r) {
  const text = r.text || '';
  const links = (r.links || []).filter((u) => !text.includes(u));
  // the same bare marker over and over reads as one: [photo] [photo] [photo] -> [3 photos]
  const tags = [];
  for (const t of (r.attachments || []).map(attachmentTag)) {
    const last = tags.at(-1);
    if (last && last.tag === t && /^\[[a-z ]+\]$/.test(t)) last.n++; else tags.push({ tag: t, n: 1 });
  }
  const shown = tags.map(({ tag, n }) => (n > 1 ? `[${n} ${tag.slice(1, -1)}s]` : tag));
  return [...shown, text, ...links].filter(Boolean).join(' ');
}

// dump is 'thread', 'posts', false, or by record kind: { message: 'thread', post: 'posts' }
const dumpMode = (p, r) => (p.dump && typeof p.dump === 'object' ? p.dump[r.kind] || false : p.dump) || false;
const dumps = (p) => (p.dump && typeof p.dump === 'object' ? Object.values(p.dump).some(Boolean) : /^(thread|posts)$/.test(p.dump || ''));
const msOf = (r) =>(Number.isFinite(r.time) ? r.time : Date.parse(`${r.day}T12:00:00Z`));

// source-dump.js: the records of `dump: 'thread'` plugins in a time range as conversations, and of `dump: 'posts'`
// plugins as entries that each stand alone (a post, a note, a review). -> { threads: [{ title, msgs }], posts }
// A record marked `detail` (one of thousands of likes) is left out unless `all` (the search index asks for it).
// `ids` adds each record's ref.locator in brackets (an Immich asset id, a message number) to quote back.
// `from` and `to` (UTC ms) say which months' records to load at all; `fresh` re-reads the exports.
function dumpRecords(inRange, want = () => true, { all = false, ids = false, from, to, fresh = false } = {}) {
  const ctx = context();
  const threads = [], posts = [];
  for (const p of findPlugins().values()) {
    if (!dumps(p) || !(want(p.id) || (p.family && want(p.family))) || (p.detect && !p.detect(ctx))) continue;
    const byThread = new Map();
    for (const r of savedRecords(p, ctx, { from, to, fresh })) {
      const mode = dumpMode(p, r);
      if (!mode || r.shadowed || (r.detail && !all)) continue;   // shadowed: another record has this one, more fully
      const ms = msOf(r);
      if (!inRange(ms)) continue;
      const t = r.thread || p.name || p.id;
      // What a rollup reads is masked like everything else (identifiers, former names): the words stay, and
      // nothing that mustn't be copied into the archive is in front of the reader. maskDump: false leaves a
      // plugin's text as the export has it.
      const mask = p.maskDump === false ? (s) => s : scrub;
      const show = ids && r.ref && r.ref.locator ? (s) => `${mask(s)} [${r.ref.locator}]` : mask;
      if (mode === 'posts') {
        const body = recordText(r), head = `${t}${r.author ? ` (${r.author})` : ''}`;
        posts.push({ ms, text: show(body ? `${head}:${body.startsWith('\n') ? '' : ' '}${body}` : head) });
        continue;
      }
      (byThread.get(t) || byThread.set(t, []).get(t)).push({ ms, author: r.author || '?', text: show(recordText(r)), raw: recordText(r), show });
    }
    for (const [title, msgs] of byThread) {
      // the Wi-Fi password sent as a one-word answer to someone asking for it (masking sees one message at a time)
      if (p.maskDump !== false) {
        const inOrder = [...msgs].sort((a, b) => a.ms - b.ms);
        for (let i = 1; i < inOrder.length; i++) {
          if (/\bwi-?fi\b[^\n]{0,30}\b(?:password|pass|pw|code)\b/i.test(inOrder[i - 1].raw || '') && /^\s*\S{4,40}\s*$/.test(inOrder[i].raw || '')) inOrder[i].text = inOrder[i].show('[password]');
        }
      }
      for (const m of msgs) { delete m.raw; delete m.show; }
      threads.push({ title, msgs });
    }
  }
  return { threads, posts };
}

// Every plugin's attachments, with what the record says about them: when, which conversation, who sent it.
// -> [{ path, rel, type, ms, day, source, thread, author, people, record, transcript, tried, caption }]
// (transcript: it has speech; tried: transcribe-audio.py has been over it, speech or not)
function media(want = () => true) {
  const ctx = context();
  const out = [];
  for (const p of findPlugins().values()) {
    if (!want(p.id) || (p.detect && !p.detect(ctx))) continue;
    for (const r of savedRecords(p, ctx)) {
      for (const a of r.attachments || []) {
        if (!a.path) continue;
        out.push({
          path: a.path, rel: ctx.rel(a.path), type: a.type || 'file', ms: msOf(r), day: dayOf(r), source: p.id,
          thread: r.thread || p.name, author: r.author || null, people: r.people || [], record: r.id,
          transcript: Boolean(transcript(a.path)), tried: fs.existsSync(`${a.path}.txt`), caption: caption(a.path),
          document: isDocument(a.path), read: isDocument(a.path) && Boolean(docText(a.path)),
        });
      }
    }
  }
  return out;
}

module.exports = { findPlugins, withPluginFlags, missingFlags, context, readRecords, savedRecords, render, mergeLines, addEvents, correctedEntries, unS, timelineLookup, citedIn, shiftDay, write, dumpRecords, media, attachmentTag, recordText, dayOf, scrub };
