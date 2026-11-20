# Source plugins

A source plugin teaches the kit to read one kind of export. It turns the export into **records**, one per thing
that happened, and everything after that is shared: masking identifiers, replacing former names, resolving
people through `meta/aliases.json`, writing the daily timeline lines, `source-dump.js` (what rollups read), the
search index, the viewer, saved links, and transcribing, uploading and captioning media. A plugin is the only code
a new source needs.

Plugins live in `sources/` in the kit, or in `sources/` in your own data repo, for sources only you care about. A
plugin in your data repo with the same `id` as one in the kit replaces it.

Start one with `node <kit>/scripts/run-source.js --new <id>`, which writes `sources/<id>.js` in your data repo
from `templates/source.example.js`. Run one with `run-source.js <id>`; `run-source.js` with no arguments lists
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

  dedupe: 'label',                     // how a line already in a day file is recognized: 'label' or 'line'
  dump: 'thread',                      // source-dump.js: 'thread' prints records as conversations, 'posts' as
                                       // entries that stand alone (posts, notes, reviews); false prints nothing;
                                       // or by kind: { message: 'thread', post: 'posts' }
  family: 'example',                   // optional: another --only name that includes it (messenger-e2ee: 'messenger')
  maskDump: false,                     // true: mask identifiers in what source-dump.js prints too (phone texts)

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

Write records as the export has them. Don't mask or redact them yourself: the runner masks identifiers
(`lib/pii.js`) and former names (`redact-deadname.js`) in every line it writes, so a plugin can't forget.

## Lines

The timeline has one Markdown line per thing worth a glance:

```
- **Telegram: Sam Lee**: 7 messages — *Source: _raw/telegram/result.json*
```

`lines(records)` gets one day's records (days are UTC) and returns `{ label, text, ref, time?, aside?, after? }`
objects: the bold label, what follows it, the source to cite, an optional time shown as `[HH:MM]`, and text placed
right after the label, in parentheses (`aside`: `**Twitter DM @me** (with Sam): 3 messages`) or as is (`after`).
A line may also list `seenAs`: other text that, found in the day file, means the line is already there (the start
of a note whose end rollups rewrite, or the same minute's line under a contact's old name). A line with
`replaces(oldLine)` updates the day's line under its label instead of being skipped: return `true` to put the new
line there (a later browser snapshot that saw more of the day), or a string to put that instead (the old line
with its counts updated, keeping a rollup's summary after them). A line with no `label` is written as its text
alone.

When a line can be recorded somewhere its day file doesn't show, the plugin can test that itself with
`present(line, { day, read, cited, shift })`: `line` is the line object with its rendered text in `line.line`,
`read(day)` any day file's text, `cited(file)` whether the timeline cites a file (or a folder holding it) anywhere,
and `shift(day, n)` a neighbouring day. Old documents use it (a save already cited on another day), and old blogs
(a post recorded on the day before or after, since archive copies were dated by day).

Lines are masked until masking changes nothing (one pass can uncover another identifier) and normalised as the
file will store them, so text cut through an emoji still matches once written.

## Exports that need more than a synchronous read

`read()` is synchronous. A source whose export has to be streamed (a multi-gigabyte mailbox) or decoded with an
async library keeps a separate extract step that saves what matters into `_raw/<source>/` (Claude Code's
`parse-claude-code.js` saves prompts from the transcripts, then runs the plugin), and the plugin reads that. A
plugin whose cited file the viewer already reads better (Gmail's mbox, Discord's game sessions) sets
`viewer: false`. A plugin that needs Node flags lists them (`node: ['--experimental-sqlite']` for `node:sqlite`), and
`run-source.js` restarts itself with them. Conversations usually get one
line per thread per day; activity (searches, achievements, plays) usually gets one line per kind per day.

**Keep labels stable.** Rollups add a summary after a line's label, and later runs recognize the line by its label
(`dedupe: 'label'`) or by its whole text (`dedupe: 'line'`, for sources with several same-labeled lines a day; a
label that comes twice in one day is matched by its whole line either way). Whole-line matching tolerates the
bracketed pronoun corrections rollups make (`[they]`). `dedupe: 'file'` leaves alone a day that already cites the
line's source file, for sources whose lines rollups rewrite whole.
Changing a label's wording after a source has been written makes duplicates.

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

`node <kit>/scripts/run-source.js <id> --check` renders every line and reports how many are already in the
timeline; `--dry` prints the lines that would be added; `--records` prints the records as JSON lines. A record
with no id, kind, time or `ref.file`, or an id used twice, stops the run with the record named; a time that
lands in the early 1970s gets a warning, since that's usually seconds given as milliseconds.

`source-dump.js`, `media-list.js` and `stats.js` read a plugin's records from the archive's store
(`lib/store.js`), remade when the plugin's file or its export changes. While writing a plugin that's automatic; if a dump ever looks
behind the export, `source-dump.js <period> --fresh` re-reads it. The saved records leave out `data`, which is
for the plugin's own `lines()`.
