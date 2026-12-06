# Source plugins

A source plugin teaches the kit to read one kind of export. It turns the export into **records**, one per thing
that happened, and everything after that is shared: masking identifiers, replacing former names, resolving
people through `meta/aliases.json`, making the daily timeline lines, `source-dump.js` (what rollups read), the
search index, the viewer, saved links, and transcribing, uploading and captioning media. A plugin is the only code
a new source needs.

Plugins live in `sources/` in the kit, or in `sources/` in your own data repo, for sources only you care about. A
plugin in your data repo with the same `id` as one in the kit replaces it.

Start one with `node <kit>/scripts/run-source.js --new <id>`, which writes `sources/<id>.js` in your data repo
from `templates/source.example.js`. Run one with `run-source.js <id>`, which reads the export and keeps its
records in the archive's store; `run-source.js` with no arguments lists
the plugins and whether their exports are in `_raw/`, and `run-source.js --all` runs every one whose export is. See `sources/telegram.js` (a messenger), `sources/steam.js` (activity
rolled up per day), `sources/twitter.js` (posts and conversations in one export) and `sources/discord.js` (two
exports of the same messages, one fuller) for complete examples.

## The plugin

```js
// sources/example.js
module.exports = {
  id: 'example',                       // short, lowercase; also the --only name in source-dump.js
  name: 'Example',
  describe: 'Settings → Privacy → Download your data; unzip into _raw/example/',
  folder: 'example',                   // where under _raw/ its files are (a list, or (ctx) => list from the config):
                                       // the viewer reads it only for files there
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'example', 'data.json')),

  // Every record in the export. An array or a generator; synchronous.
  *read(ctx) { /* yield records */ },

  // Optional. The day's timeline lines from that day's records (see "Lines"). Without it, each record
  // becomes a line of its own.
  lines(records, ctx) { return [/* { label, text, ref } */]; },

  dedupe: 'label',                     // how a day file's line is recognized as standing for one of these: 'label' or 'line'
  dump: 'thread',                      // source-dump.js: 'thread' prints records as conversations, 'posts' as
                                       // entries that stand alone (posts, notes, reviews); false prints nothing;
                                       // or by kind: { message: 'thread', post: 'posts' }
  identity: 'id',                      // how a record is known again in a later read: 'id' (the default), or
                                       // 'content' when ids are positions in the export (see "Kept records")
  keep: true,                          // false: records a later read lacks are let go, not kept (a photo library)
  family: 'example',                   // optional: another --only name that includes it (messenger-e2ee: 'messenger')
  maskDump: true,                      // false: leave this plugin's text unmasked in what source-dump.js prints
                                       // (by default the dump masks identifiers and former names, like day lines)

  // Optional: anything the source keeps besides day lines, after a real run (Keep saves long notes to memory/)
  finish(records, ctx) { return 'a one-line report, or null'; },
};
```

`ctx` holds `RAW` and `DATA` (absolute paths), `config` (the data repo's `soul-dox.config.js` over the kit's
defaults), `rel(absPath)` (a path as `_raw/...`, for citing), and `aliases.name(platform, handle)`, the canonical
name for a handle or `null`.

## Records

```js
{
  id: 'chat-42:1871',          // required: stable and unique within the source (the export's own ids are best)
  kind: 'message',             // required: message | post | comment | visit | play | purchase | note | call | ...
  time: 1716289084000,         // UTC milliseconds; or, when only the date is known:
  day: '2024-05-21',           //   the date instead of time
  thread: 'Example: Sam Lee',  // the conversation, for messages
  author: 'Sam Lee',           // who wrote it (already resolved to a name where possible)
  people: ['Sam Lee'],         // who else took part
  text: 'see you at 7',        // what it said, as plain text, without markers for its attachments
  attachments: [{ path: '/abs/path/voice.ogg', type: 'voice', label: '[voice message, 12s]' }],
  links: ['https://example.com/a'],   // links the record points to that its text may not show
  data: { },                   // anything else the plugin's lines() needs
  ref: { file: '_raw/example/data.json', locator: 'chat 42, message 1871' },   // required: where it came from
  // ref.also: ['_raw/…']   other cited files it belongs with (the viewer shows it for those too)
  // shadowed: true         another record holds this one more fully: lines count it, readers skip it
  // detail: true           one of too many to read (most Twitter likes): source-dump.js prints it only with --all,
  //                        which the search index uses, so rollups read the day line instead
}
```

Attachment types are `photo`, `video`, `video_message`, `voice`, `audio`, `gif`, `sticker` and `file`; `path` is
the file in `_raw/` when the export includes it, and `label` is how to show it when there's nothing better
(default: `[photo]`, `[video]` and so on). Readers show a voice note or video with its transcript
(`[voice message: "…"]`) and a photo with its caption (`[photo: "…"]`) once those exist.

Write records as the export has them. Don't mask or redact them yourself: identifiers (`lib/pii.js`) and former
names (`redact-deadname.js`) are masked in every line as it is rendered, so a plugin can't forget.

Records are kept in the store, and `lines()` runs on the kept copy, often one day at a time and in a later
process than `read()`. So everything `lines()` needs must be in the record, and `data` must come back from JSON
as it went in: plain objects, arrays, strings, numbers and booleans (no Date, Map or function, and don't tell
`undefined` from a missing key). Don't lean on something `read()` left in a variable.

## Kept records

An export can come back with less than it had: the service deleted old activity, a conversation was removed, a
tool your plugin calls wasn't installed for one run. The records the last read had and this one lacks are then
kept, in `_raw/kept/<id>.jsonl`, and go on being part of the plugin's records (and making their lines) until a
read has them again. You don't write anything for this, but two fields decide how it works for your source:

- **`identity`**: how a record is recognized as the same one in two reads. The default is its `id`, which is
  right when ids come from the export itself (a message's own id, a file's path, a date and a name): give records
  such ids when the export has them. When the best id you can give is a position (`${file}:${i}`), a newer export
  shifts every position, so say `identity: 'content'`: records are then matched by kind, time, text and links
  (and `data`, for a record with neither text nor links). Keep names you resolve through `ctx.aliases` out of
  `text` for such a plugin where you can (put them in `thread`, `author` or `data`), since a record whose text
  changes looks like a new one.
- **`keep: false`**: for an export that mirrors something meant to shrink, where a record that leaves should
  leave the timeline (the photo library, whose duplicates get merged; the calendar, whose events move).

A read that lacks more than half of what the last one had is not taken at all, and `run-source.js <id> --keep` or
`--accept` settles it; you'll meet this when you change how your plugin makes ids (`--accept`, to re-read the
same things under the new ids). `--forget` drops kept records. [architecture.md](architecture.md) has the whole of it.

## Lines

A day has one Markdown line per thing worth a glance:

```
- **Telegram: Sam Lee**: 7 messages — *Source: _raw/telegram/result.json*
```

Nothing writes these into the day files. They are generated from the records and merged into a day when it is
read (`lib/days.js`; [architecture.md](architecture.md), "The merged day"); a day file holds only the lines someone
gave a summary or wrote by hand, and such a line stands for the generated one it is recognized as.

`lines(records)` gets one day's records (the owner's local day) and returns `{ label, text, ref, time?, aside?, after? }`
objects: the bold label, what follows it, the source to cite, an optional time shown as `[HH:MM]`, and text placed
right after the label, in parentheses (`aside`: `**Twitter DM @me** (with Sam): 3 messages`) or as is (`after`).
A line may also list `seenAs`: other text that, found in the day file, means the line is already there (the start
of a note whose end rollups rewrite, or the same minute's line under a contact's old name). A line with
`replaces(oldLine)` is asked about the day file's line under its label, when there is one that differs: return
`true` to show the new line in its place (a later browser snapshot that saw more of the day), or a string to show
that instead (the old line with its counts updated, keeping a rollup's summary after them). The file itself is
left as it is. A line with no `label` is its text alone.

When a line can be recorded somewhere its day file doesn't show, the plugin can test that itself with
`present(line, { day, read, cited, shift })`: `line` is the line object with its rendered text in `line.line`,
`read(day)` any day file's text, `cited(file)` whether a day file cites a file (or a folder holding it) anywhere,
and `shift(day, n)` a neighbouring day. Both look at the day files, at what is written down, never at generated
lines. Old documents use it (a save already cited on another day), and old blogs (a post recorded on the day
before or after, since archive copies were dated by day). Because `replaces` and `present` are functions, a day
with such a line has that plugin's `lines()` run again when the day is merged; plugins without them are served
from the stored lines.

Lines are masked until masking changes nothing (one pass can uncover another identifier) and normalised as a
file would store them, so text cut through an emoji still matches a copy of the line in a day file.

## Exports that need more than a synchronous read

`read()` is synchronous. A source whose export has to be streamed (a multi-gigabyte mailbox) or decoded with an
async library keeps a separate extract step that saves what matters into `_raw/<source>/` (Claude Code's
`parse-claude-code.js` saves prompts from the transcripts, then runs the plugin), and the plugin reads that. A
plugin whose cited file the viewer already reads better (Gmail's mbox, Discord's game sessions) sets
`viewer: false`. A plugin that needs Node flags lists them (`node: ['--experimental-sqlite']` for `node:sqlite`), and
`run-source.js` restarts itself with them. Conversations usually get one
line per thread per day; activity (searches, achievements, plays) usually gets one line per kind per day.

**Keep labels stable.** Rollups put a line into the day file with a summary after its label (`annotate.js`), and
that line stands for the generated one as long as it is recognized: by its label (`dedupe: 'label'`) or by its
whole text (`dedupe: 'line'`, for sources with several same-labeled lines a day; a label that comes twice in one
day is matched by its whole line either way). Whole-line matching tolerates the bracketed pronoun corrections
rollups make (`[they]`). With `dedupe: 'file'`, a day file that cites the line's source file stands for all of
that source's lines for the day, for sources whose lines rollups rewrite whole.
Changing a label's wording makes duplicates: the day shows the line with its summary under the old label and the
generated one under the new.

## In the viewer

Clicking a timeline line's source in the viewer (`ui/`) shows the plugin's records from that file on that day,
with their author, time, attachments and `ref.locator`. When the line's label is one of the records' `thread`s
(or the label `lines()` gives a single record), only those records are shown. A record with no `text` is shown as
the line `lines()` makes from it alone, so activity plugins need nothing extra. The viewer reads each plugin once
and again only when one of its files changes; plugins take precedence over the viewer's built-in readers.

## Media

`node <kit>/scripts/media-list.js` lists every plugin's attachments with what their records know (when, which
conversation, who sent it) and counts what's transcribed and captioned. From that one list:

- `--transcribe` runs `transcribe-audio.py` over the voice notes and videos not yet tried, writing `<file>.txt`
  beside each.
- `--immich <file.json>` writes a metadata file for `immich-upload.js <folder> --metadata=<file.json>
  --metadata-only`: each photo and video gets the record's time, an album named for its conversation, and
  `Source/<id>` and `From/<sender>` tags.
- `caption-images.js` writes `<file>.caption.txt` beside each image it captions, which the dump, the viewer and
  the search index then show.

## Links

Links in what `source-dump.js` prints are saved by `fetch-links.js` like any other. For a plugin with `dump: false`,
it reads the records' `links` directly.

## Checking a plugin

`node <kit>/scripts/run-source.js <id> --check` reads the export, renders every line and reports how many would
be new to the timeline, changed or gone (and how many records would be kept from the last read), storing nothing; `--dry` prints them; `--records` prints the records as
JSON lines. `source-dump.js YYYY-MM-DD --days-only` shows a day as it reads. A record
with no id, kind, time or `ref.file`, or an id used twice, stops the run with the record named; a time that
lands in the early 1970s gets a warning, since that's usually seconds given as milliseconds.

`source-dump.js`, `media-list.js` and `stats.js` read a plugin's records from the archive's store
(`lib/store.js`), remade when the plugin's file or its export changes. While writing a plugin that's automatic; if a dump ever looks
behind the export, `source-dump.js <period> --fresh` re-reads it. Readers get the saved records without `data`,
which is kept for the plugin's own `lines()`.
