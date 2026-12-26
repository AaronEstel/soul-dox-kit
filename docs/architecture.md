# How the archive is built

## Layers

1. **`_raw/`**: the exports exactly as downloaded and unzipped. Never edited, never committed. (`_raw/kept/` is
   the kit's own: records a newer export no longer has; see "Kept records".)
2. **The days.** A day is read from two places. Each source's records make *generated lines*, one per source
   item: a post's text, a day's listening, or a *stub* for a conversation:
   `- [14:02] **Messenger: Jane Doe** (12 messages) — *Source: _raw/facebook/...*`.
   They are kept in the store, not in a file. `timeline/daily/YYYY-MM-DD.md` holds only what someone wrote or
   changed: a line given a summary, a hand-written event, and everything outside `## Events` (notes). A day *as it
   reads* is its file with the generated lines it doesn't already have (see "The merged day"). Every reader takes
   days that way: `source-dump.js YYYY-MM --days` for a month, `source-dump.js YYYY-MM-DD --days-only` for a day,
   `store.days()` and `store.dayText(day)` in code. A day file read by itself is not the day.
3. **Summaries**: the agent reads a month's full sources and writes `timeline/monthly/YYYY-MM.md`, then
   `timeline/yearly/YYYY.md`. Along the way it gives stubs a one-line summary (`annotate.js`, which puts the line
   into the day file with the summary after its bold label), tags what the sources say about people (`tag.js`;
   see "Tags and the dossier as it reads"), keeps the hand-written top of `people/` dossiers and the `memory/`
   documents current, and records new aliases.
4. **Viewer** (`ui/`): a small server that renders all of it, cites back into `_raw/` for any line, and takes
   reader comments into `meta/comments.md`.

## Parser conventions

Every source is a plugin: a file in `sources/` that reads an export into standard records, which
`scripts/run-source.js` turns into lines with everything below handled for it. See [plugins.md](plugins.md).
The `parse-<source>.js` scripts are the old names for `run-source.js <source>`, kept so earlier notes still work;
a few (Gmail, Epic, Bluesky, Discord's games, Claude Code, photos) first save a small file from a large or
encoded export, which the plugin then reads.

- **Run from the data repo.** `scripts/lib/paths.js` finds it (the nearest folder with `soul-dox.config.js` at or
  above the current one, else `SOULDOX_DATA`), and `_raw/` and the search index (also from a worktree, whose
  `_raw/` and `.souldox-index/` live in the main checkout).
- **Parsers write no day file.** `run-source.js <id>` reads the export and keeps its records in the store; the
  lines come from there whenever a day is read. It reports which lines are new, changed or gone since the last
  read. A line someone gave a summary stays as it is in the day file and stands for the generated one: most are
  recognized by their bold label (and time), so keep labels stable.
- **Days are the owner's local days** and times in lines are `[HH:MM]` on their clock (`timezone`, `timezones`
  and `trips` in the config; `lib/local-time.js`). `source-dump.js` prints a period's full content the same way.
- **Records are kept in the store.** Readers (`source-dump.js`, `media-list.js`, `stats.js`) take a plugin's
  records from `.souldox-index/archive.db` (`lib/store.js`, SQLite) rather than parsing the export again. A
  plugin is read again when its file or a file it requires changes, when the config changes (masking rules and
  other settings applied after records don't count), when a name it looked up in `meta/aliases.json` would now
  come out differently, or when a file its records cite, or the folders around those files, change.
  `run-source.js` always reads the export itself.
- **Masking when rendered.** Every generated line passes through `lib/pii.js` (`maskPII`) and
  `redact-deadname.js` (`redactDeadnames`) when it is made from its record, so a new masking rule or former name
  reaches every generated line the next time days are read (the lines are made again from the stored records; no
  export is read). `redact-pii.js` and `redact-deadname.js` go over the day files, which hold what was written by
  hand: run them after writing summaries or notes.
- **Names, not handles.** Platform handles resolve to people through `meta/aliases.json`; phone contacts can
  resolve by first name only when the alias's platform starts with "Phone contacts".

## Personal settings

`scripts/lib/config.js` loads `soul-dox.config.js` from the data repo over a set of defaults. Anything that would
name the owner or the people around them goes there: the owner's display names and handles, the time zone, extra
masking rules (known emails and handles, home streets, nearby towns), former names, device folders, and a few
per-source maps. `templates/soul-dox.config.example.js` documents each key.

## The store

`.souldox-index/` holds everything that is structured, in SQLite (`lib/store.js`; built into Node, nothing to
install). `archive.db` is made from the exports and shared by every checkout of the data repo: `records` (every
plugin's records, with the conversation, author, time and text as columns, and their `data` for making lines) and
`gen` (each plugin's rendered day lines). `days-<checkout>.db` belongs to one checkout, since a worktree's day
files differ from the main checkout's: `days` (each day's merged text), `cites` (each `*Source: …*` by day and
source) and `lines` (each event line's label, time and text, and the plugin a generated one came from). All of it
is derived and can be deleted; the exports and the day files remain the record, and the next command builds it
again (reading every export takes minutes). `rollup-status.js` and `upkeep.js` count from `cites`,
`source-dump.js` reads `records` by time and days from `days`, and `stats.js` answers questions of amount (who
said how much in a month's conversations, messages with one person by year) without anything being read.

### Kept records

The generated lines live only in the store, so the store must not forget a record because an export came back
with less: a service deletes old activity, a conversation is gone from the next download, a tool a plugin needs
(poppler's `pdftotext`, for PDFs) wasn't on the PATH for one run. Where the store takes a fresh read
(`settle()` in `lib/store.js`; the same for `run-source.js`, a reader's automatic re-read and `--fresh`), the
records the last read had and this one lacks are written to `_raw/kept/<plugin id>.jsonl`: one JSON record per
line, whole, with a `keptAt` date. A plugin's records are what `read()` yields plus every kept record the read
doesn't have, and that is what the store holds, what lines are made from and what dumps print. The kept files sit
with the exports, so they are backed up with them, and a store deleted and built again has the same days. A
record that comes back in a later read takes its kept copy's place.

- **Which record is the same one.** By its id, where ids are the export's own (a message id, a file's path). A
  plugin whose ids are positions in the export says `identity: 'content'`: records are then told apart by kind,
  time, text and links (`data` too, for one with neither text nor links), counted when several are alike, and
  missing ones are only looked for when the export's files changed since the last read (with the same files, a
  different result comes from the code, the config or a name in `aliases.json`, and just replaces the old one).
- **A read that lacks more than half** of what the last one had is not taken: the export was probably moved, or
  an edit changed the ids. The store and the lines stay as they were, the command fails and says so (a reader
  goes on with the stored records and repeats the note on stderr), and `run-source.js <id> --keep` (take it, keep
  everything missing) or `--accept` (take it as it is: the missing records and their lines go) settles it.
- **`keep: false`** on a plugin: its export mirrors something that is meant to shrink (the photo library, where
  duplicates get merged; the calendar, where events move), and what leaves it leaves the timeline.
- `run-source.js <id> --forget <record id>…` or `--forget-all` drops kept records that shouldn't stay.

A plugin whose export is missing from `_raw/` altogether is not read, and keeps what the store has.

## The merged day

`lib/days.js` makes a day: the day file's text, if there is one, then each plugin's lines for that day in turn
(the order `run-source.js` lists plugins), leaving out the lines that are already there. "Already there" is what
it always meant when parsers wrote the files (`mergeLines()` in `lib/plugins.js`): the text holds the line's bold
label, or the whole line for sources with several lines under one label; it cites the line's file, for sources
whose days count as done once cited; it holds one of the line's `seenAs` texts; it matches apart from a rollup's
bracketed corrections; or the plugin's `present()` hook says the line is recorded elsewhere. New lines go above
`## Notes`, or under a new `# date` and `## Events` when the day has no file, and a line with `replaces()` shows
in place of the file's older one. A day exists when it has a file or any line.

Three things are kept so this isn't worked out on every read:

- **Generated lines** (`gen`), made again from the stored records when a plugin's records were re-read, and when
  what renders them changed: the config (masking rules and former names included), the code in `lib/plugins.js`
  and what it loads, or a name `lines()` looked up in `meta/aliases.json`. Only the days whose lines came out
  different are marked (`gen_days.rev`).
- **Merged text** per day (`days`), made again when the day file's size or date changes, when a plugin's lines for
  that day changed, or when something a `present()` hook looked at did (another day's file, whether a file is
  cited in any day file). `present()` always looks at the day files, at what is written down.
- `replaces()` and `present()` are functions and can't be stored, so for a day with such a line the plugin's
  `lines()` runs again on that day's stored records when the day is merged.

Two scripts write day files. `annotate.js <day> "<label>" "<text>"` puts a generated line into its day file with a
note (or as it is, `--materialize`), keeping its time, label, counts and citation, so the file's line stands for
the generated one; `--file` takes many at once. `slim-days.js` is for a timeline that parsers wrote into: it takes
every line still exactly as generated out of the day files, checks that each day reads with the same lines as
before, keeps in the file the few that are needed for that, and deletes files left with nothing but headings.

## Tags and the dossier as it reads

A dossier is read the way a day is: the hand-written file (`people/<slug>.md`), then a section generated from
the person's **tags** ([tags.md](tags.md)). A tag marks one piece of the archive as being about a person or a
topic: `{ kind, person or topic, day, record, quote, text }` in `meta/tags.jsonl` (the main checkout's), written
with `tag.js` when something is worth a line in a dossier or a list, not for every mention. It keeps the store
record it rests on as a reader comment does (plugin, id, time, how the text starts), so it finds the record again
after an export is re-read (`tag.js --check` writes the new ids down), and a quote is only accepted when the
record's text holds it. `lib/tags.js` renders `## From the record`: the tags by year, then wants, compliments and
meetings under headings of their own, each line with its quote, conversation and citation, masked like any
generated line. `dossier.js`, the MCP server's `read_archive`, the viewer's person page and the search index all
read dossiers through it, and `source-dump.js … --days` prints a period's tags beside what they rest on, so a pass
over the period sees what is already tagged. `tag.js --render <kind>` prints the lists other kinds make
(compliments by year, wants by person). Tags are not a source: no day line comes from them, no day exists
because of one, and no summary goes stale over them.

Adding a tag appends one line to the file with a single write, so agents working at the same time don't lose each
other's; dropping, renaming and re-anchoring rewrite it.

## Around the day

Some of what shaped a day is in no export: the weather, a holiday, the news, the moon. `lib/context.js` gives it
for any date, and it is deliberately not a source: it makes no day lines, no day exists because of it, the search
index doesn't hold it and no summary goes stale over it. `dayContext(day)` returns

- **where** the owner was living (`config.context.places`: homes in order, and stays away, which have a `to`);
- **the weather** there: high, low, rain or snow, wind, sunrise and sunset, from Open-Meteo's archive of the ERA5
  reanalysis (every day since 1940). The sky is named from how much of the daylight had sun, and rain or snow
  only when some was measured, since the archive's own daily code is the day's worst hour;
- **holidays** (`lib/holidays.js`): United States ones by rule, the larger ones kept by the Hebrew, Islamic and
  Chinese calendars (through `Intl`), meteor-shower peaks, the clocks changing, and `config.context.dates`;
- **the sky** (`lib/sky.js`): the moon's phase and when it turned, solstices and equinoxes, eclipses, the sun's
  and moon's signs, planets turning retrograde, and with `config.context.birth` the transits to the owner's birth
  chart (returns, and the slow planets' exact aspects). Worked out from short formulas (Meeus for the sun and
  moon, JPL's approximate elements for the planets): phases and seasons to within minutes, stations and exact
  transits to within a day or so. Without a birth time the chart is cast for noon and the moon's degree left out;
- **the news**: Wikipedia's Current events portal, a page a day since 2002, kept as its headings and items
  without the links;
- **the wake window** (`lib/day-stats.js`): the first and last thing the owner did by the clock, either side of
  the night's longest quiet stretch (3.5 to 14 hours, ending between 3 AM and 3 PM), and Google Fit's sleep when
  there is one. Only the owner's own acts count (messages they wrote, pages opened, plays, posts); mail received,
  other people's messages, the calendar, a shared speaker and photos (whose clocks often lack a zone) don't, and
  a text counts only inside an exchange. It is an estimate from absence, and says what each end rests on.

`scripts/fetch-context.js` fetches the weather and the news into `_raw/context/` (only what's missing; `upkeep.js
--run` calls it), sending a town's coordinates to two decimals and page titles, nothing else. Everything besides
is computed when asked. `source-dump.js … --days` prints it as one line under each day's heading (`--news` adds
headlines, `--no-context` leaves it off), and the viewer shows it above the day as a row that opens.

## Day summaries

`scripts/day-summary.js` writes what a rollup concludes about a day into its day file: a `## Summary` section
above `## Events` (a sentence or three, and a `**Mood:**` line from a fixed set of words when two or more things
in the day agree), and inferences as bullets under `## Notes`. `--file` takes a month's worth as JSON lines;
`--status` counts the days that have one. The viewer shows the summary above the day's events. The wake window
is never written into a file: it is recomputed as sources arrive.

## Staleness

Every summary ends with a hidden stamp: `<!-- rollup: {"date":…,"days":…,"sources":{…}} -->`, the sources and
line counts it was built from. `rollup-status.js` compares the stamps with the days as they read now and lists
summaries that are missing, or stale because a new source arrived or a source grew by 25%+. For a stale month it
prints the `source-dump.js … --cites=… --only=…` command for just the new material (those sources' day lines
and full text), so the summary can be revised rather
than rewritten. `rollup-status.js --stamp YYYY-MM` refreshes a stamp after the summary is rewritten.

## Search

- **Passages.** `lib/archive-chunks.js` splits the markdown: a day's lines (as it reads, generated lines included) packed into passages of up to
  ~1,100 characters (activity logs such as searches, pages opened, plays and follows packed separately, as
  `activity`), summaries by section, dossiers by bullet groups (as they read: the file, then the lines their tags
  make), memory and life documents by section. Each
  passage starts with context it may not state itself ("2016-03-07, Monday", "Dossier: Jane Doe").
  `lib/message-chunks.js` runs `source-dump.js` a year at a time and makes one passage per conversation per day
  (split when long); a day's tweets, posts, notes and documents get a passage each, texts and calls with one
  person are grouped by day, and messages with nothing to read (an attachment alone, a reaction, a call notice)
  are left out. Masked and redacted like parser output.
- **Embeddings.** `lib/embed.js`: bge-small-en-v1.5 (384 dimensions) through transformers.js and ONNX Runtime.
  Passages on DirectML (fp16) when available, else the CPU; queries always on the CPU (fp32), which gives the
  same vectors.
- **Index.** `build-index.js` writes `.souldox-index/`: `chunks.jsonl` (passage text and where it came from),
  `vectors.f32` (one row per passage), `meta.json`, and `cache/`, every embedding so far keyed by a hash of the
  model and the passage's text, so a rebuild embeds only what changed and an interrupted build resumes.
- **Ranking.** `lib/search.js` scores every passage by cosine similarity and by BM25 over its words (light
  stemming, quoted phrases), takes the top 150 of each, and merges them by reciprocal rank fusion (k = 60).
  Activity passages count three-quarters. A query that is only a person's name puts their dossier first. At
  most two passages per file and kind, and three per conversation, are returned.
- **Serving.** `search-archive.js` (command line) and `mcp-archive.js` (MCP over stdio: `search_archive`,
  `read_archive` limited to `.md` files under `timeline/`, `people/`, `memory/` and `life/`, a day coming as it
  reads, generated lines included, and a dossier with the section its tags make). The server loads the
  model and index on the first search and reloads the index after a rebuild.

## Upkeep

`scripts/lib/upkeep.js` lists the *exports* (one Takeout feeds a dozen plugins): how often each is due, who fetches
it (`request`, `browser`, `device`, or `script` for what the kit fetches itself), and which files under `_raw/`
show when it was last fetched (for a `script` job, also when it last ran well, since a run that finds nothing new
changes no file). A script job marked `remote` asks someone else's service, and is held to its interval: not run
sooner even when named with `--only` (that takes `--force`), and after two failures in a row not tried again until
a full interval has passed. An export's state is worked out, not stored: due when its newest file is older
than its interval, waiting when the owner marked it requested and nothing newer has arrived. Only what the owner
decides (requested, snoozed, off, notes, their own reminders) is kept, in `meta/upkeep.json`. `scripts/upkeep.js
--run` runs the `script` jobs that are due, then `run-source.js --all` and, if the timeline changed (a generated
line or a day file), the masking scripts, `fetch-links.js` and `build-index.js`; each job's result goes to
`.souldox-index/upkeep-runs.json` for
the viewer's Upkeep page. `config.upkeep.exports` changes intervals, turns exports off and adds new ones.

The viewer logs what's done in it to `_raw/viewer/activity.jsonl` (`ui/state.js`), and `sources/viewer.js` turns
the owner's part of that into a day line like any other source.

## The agent's job

The agent instructions live in the data repo (from `templates/data-repo/`): `CLAUDE.md` for the archive's rules,
and `.claude/commands/rollup.md` and `ingest.md` for the monthly and yearly work. The key rule: **a rollup
includes the ingest.** Stubs are pointers; every summary is written from the full sources for the period. The
agent never opens a day file to learn a day (most of its lines aren't in it): it reads days with `source-dump.js`,
gives lines their summaries with `annotate.js`, and edits a day file only for notes and events of its own.

What the agent reads is kept short, since a busy month's sources run to hundreds of thousands of characters:
`source-dump.js YYYY-MM --days` prints the month's days without their citations (about a third of their
length) and then the sources, with conversations under a heading per day and the sender named only when it
changes. `--flat` gives every message line its date and sender, for scripts that parse the output (the search
index, `orbit.js`).

The owner's comments reach the agent in the same reading. A comment left in the viewer is about a page, or about
one line of a day, one raw record behind a line, or the words selected in a summary or dossier, and
`meta/comments.md` says which in plain lines under the comment's heading (`Line:`, `Record:`, `Quote:`;
`lib/comments.js`). `source-dump.js … --days` prints each open one beside what it is about: under its day line,
under its message or post in the sources, otherwise at the top of its day, and for the period's summary at the
top of the dump (never with `--flat`). A line is found again by its text, else its label; a record by its id
while its time and text still match (ids that are positions move with a new export), else by plugin, time and
text. `comments.js --resolve <id> "what changed"` marks one applied.

`init-data-repo.js --update`, run from a data repo, writes the kit's current commands over the data repo's, so
the archive's own rules belong in its `CLAUDE.md`.
