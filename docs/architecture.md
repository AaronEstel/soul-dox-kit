# How the archive is built

## Layers

1. **`_raw/`**: the exports exactly as downloaded and unzipped. Never edited, never committed.
2. **`timeline/daily/YYYY-MM-DD.md`**: one file per day (UTC), with an `## Events` list. Parsers add one line per
   source item: a post's text, a day's listening, or a *stub* for a conversation:
   `- [14:02] **Messenger: Jane Doe** (12 messages) — *Source: _raw/facebook/...*`.
3. **Summaries**: the agent reads a month's full sources and writes `timeline/monthly/YYYY-MM.md`, then
   `timeline/yearly/YYYY.md`. Along the way it adds a one-line summary after each stub's bold label, updates
   `people/` dossiers and `memory/` documents, and records new aliases.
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
- **Idempotent.** A parser re-run on the same export adds nothing. Most dedupe on the line's bold label (and
  time), so a summary added after the label later doesn't cause a duplicate. Keep labels stable.
- **Days are UTC**; times in lines are `[HH:MM]` UTC. `source-dump.js` prints a period's full content in your
  local time (`timezone` in the config), which is what the agent reads.
- **Records are kept in the store.** Readers (`source-dump.js`, `media-list.js`, `stats.js`) take a plugin's
  records from `.souldox-index/archive.db` (`lib/store.js`, SQLite) rather than parsing the export again. A
  plugin is read again when its file or a file it requires changes, when the config changes (masking rules and
  other settings applied after records don't count), when a name it looked up in `meta/aliases.json` would now
  come out differently, or when a file its records cite, or the folders around those files, change.
  `run-source.js` always reads the export itself.
- **Masking on write.** Every line passes through `lib/pii.js` (`maskPII`) and `redact-deadname.js`
  (`redactDeadnames`) before it's compared and written. Running `redact-pii.js` and `redact-deadname.js` over the
  whole timeline afterwards catches anything written by hand.
- **Names, not handles.** Platform handles resolve to people through `meta/aliases.json`; phone contacts can
  resolve by first name only when the alias's platform starts with "Phone contacts".

## Personal settings

`scripts/lib/config.js` loads `soul-dox.config.js` from the data repo over a set of defaults. Anything that would
name the owner or the people around them goes there: the owner's display names and handles, the time zone, extra
masking rules (known emails and handles, home streets, nearby towns), former names, device folders, and a few
per-source maps. `templates/soul-dox.config.example.js` documents each key.

## The store

`.souldox-index/archive.db` holds everything that is structured, in one SQLite file (`lib/store.js`; built into
Node, nothing to install): `records` (every plugin's records, with the conversation, author, time and text as
columns), and an index of the day files, `cites` (each `*Source: …*` by day and source) and `lines` (each event
line's label, time and text), brought up to date by re-reading only the day files that changed. All of it is
derived and can be deleted; the exports and the day files remain the record. `rollup-status.js` and `upkeep.js`
count from `cites`, `source-dump.js` reads `records` by time, and `stats.js` answers questions of amount (who
said how much in a month's conversations, messages with one person by year) without anything being read.

## Staleness

Every summary ends with a hidden stamp: `<!-- rollup: {"date":…,"days":…,"sources":{…}} -->`, the sources and
line counts it was built from. `rollup-status.js` compares the stamps with the current daily files and lists
summaries that are missing, or stale because a new source arrived or a source grew by 25%+. For a stale month it
prints the `source-dump.js … --cites=… --only=…` command for just the new material (those sources' day lines
and full text), so the summary can be revised rather
than rewritten. `rollup-status.js --stamp YYYY-MM` refreshes a stamp after the summary is rewritten.

## Search

- **Passages.** `lib/archive-chunks.js` splits the markdown: a day file's lines packed into passages of up to
  ~1,100 characters (activity logs such as searches, pages opened, plays and follows packed separately, as
  `activity`), summaries by section, dossiers by bullet groups, memory and life documents by section. Each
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
  `read_archive` limited to `.md` files under `timeline/`, `people/`, `memory/` and `life/`). The server loads the
  model and index on the first search and reloads the index after a rebuild.

## Upkeep

`scripts/lib/upkeep.js` lists the *exports* (one Takeout feeds a dozen plugins): how often each is due, who fetches
it (`request`, `browser`, `device`, or `script` for what the kit fetches itself), and which files under `_raw/`
show when it was last fetched. An export's state is worked out, not stored: due when its newest file is older
than its interval, waiting when the owner marked it requested and nothing newer has arrived. Only what the owner
decides (requested, snoozed, off, notes, their own reminders) is kept, in `meta/upkeep.json`. `scripts/upkeep.js
--run` runs the `script` jobs that are due, then `run-source.js --all` and, if the timeline changed, the masking
scripts, `fetch-links.js` and `build-index.js`; each job's result goes to `.souldox-index/upkeep-runs.json` for
the viewer's Upkeep page. `config.upkeep.exports` changes intervals, turns exports off and adds new ones.

The viewer logs what's done in it to `_raw/viewer/activity.jsonl` (`ui/state.js`), and `sources/viewer.js` turns
the owner's part of that into a day line like any other source.

## The agent's job

The agent instructions live in the data repo (from `templates/data-repo/`): `CLAUDE.md` for the archive's rules,
and `.claude/commands/rollup.md` and `ingest.md` for the monthly and yearly work. The key rule: **a rollup
includes the ingest.** Stubs are pointers; every summary is written from the full sources for the period.

What the agent reads is kept short, since a busy month's sources run to hundreds of thousands of characters:
`source-dump.js YYYY-MM --days` prints the month's day files without their citations (about a third of their
length) and then the sources, with conversations under a heading per day and the sender named only when it
changes. `--flat` gives every message line its date and sender, for scripts that parse the output (the search
index, `orbit.js`).

`init-data-repo.js --update`, run from a data repo, writes the kit's current commands over the data repo's, so
the archive's own rules belong in its `CLAUDE.md`.
