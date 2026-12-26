# soul-dox-kit — Agent Instructions

This repo is the shareable tooling for building a personal archive. It must never contain anyone's personal
data. The archive itself lives in a separate data repo (see README.md and docs/architecture.md).

## Rules for changes here

- **Nothing personal.** No real names, handles, emails, addresses, phone numbers, device folder names, dates of
  someone's life, or former names, in code, comments, examples or tests. Use made-up examples (Jane Doe, Sam,
  springfield, example.com, 555 numbers). Before committing, run `node <kit>/scripts/check-kit-leaks.js` from a
  data repo: it searches the kit for that archive's names, handles, places and device folders.
- **Personal knobs go in config.** Add a default to `scripts/lib/config.js` and document it in
  `templates/soul-dox.config.example.js`; read it as `config.<key>`.
- **Paths come from `scripts/lib/paths.js`** (`DATA`, `RAW`, `INDEX`), never `__dirname/..`.
- **Parsers write no day file.** A plugin's records go into the store and its day lines are generated from them
  when a day is read (`scripts/lib/days.js`); `timeline/daily/` holds only what someone wrote or changed. Keep line
  labels stable (a line with a summary in a day file stands for the generated line of the same label), and file
  days by the owner's local day (`lib/local-time.js`). Lines are masked (`maskPII`, `redactDeadnames`) when rendered.
- **Read days through the store** (`store.days()`, `store.dayText(day)`; `source-dump.js --days` on the command
  line), never from the day files alone. Only `annotate.js`, the masking scripts and `slim-days.js` write day files.
- **Test against a data repo**: run scripts from a data repo (or from elsewhere with `SOULDOX_DATA` set) and check that a
  second `run-source.js <id> --check` reports nothing new. Set `SOULDOX_INDEX` to a scratch folder to try a change
  to the store without touching the archive's own.
- **New sources are plugins** in `sources/` (docs/plugins.md; `run-source.js --new <id>` starts one from
  `templates/source.example.js`). A plugin only reads the export into records; masking, day lines, the dump, search
  and the viewer are shared code in `scripts/lib/plugins.js`.
- **`source-dump.js` has two readers.** Agents read its default output, so keep that short: every word is paid
  for on each rollup. Scripts (`lib/message-chunks.js`, `orbit.js`) parse `--flat`, so keep that format as it is,
  or the search index re-embeds every message.
- **Readers get stored records** (`lib/store.js`: SQLite, `.souldox-index/archive.db`, in the data repo).
  A plugin's records are read from its export again when the plugin's file or a file it requires changes, when
  the config changes (apart from masking and other settings applied after records), or when the export does.
  Its lines are rendered again, from the stored records, when those were re-read or when the config, masking
  included, or `lib/plugins.js` and what it loads changed: touching those files re-renders every line (a minute or
  two on a large archive). The store is derived: never write anything there that can't be rebuilt from `_raw/`
  and the day files.
- **The store doesn't forget records.** A read that lacks records the last one had keeps them in
  `_raw/kept/<id>.jsonl` (docs/architecture.md, "Kept records"), and one that lacks more than half is refused. So
  give records the export's own ids where it has them, say `identity: 'content'` where ids are positions, and
  after changing how a plugin makes ids expect the refusal: `run-source.js <id> --accept`. Test with `SOULDOX_RAW`
  set to a throwaway copy of an export, so nothing is written under the archive's own `_raw/kept/`.
- **Dossiers are read through `lib/tags.js`** (`dossier(slug)`; `dossier.js` on the command line): the file in
  `people/` plus the section generated from the person's tags in `meta/tags.jsonl` (docs/tags.md). Only `tag.js`
  writes tags, by appending a line; nothing rewrites a dossier file for them. After a change there, run
  `node scripts/check-tags.js` (a made-up archive in the temp folder; no data repo is touched).
- Agent instructions for archives live in `templates/data-repo/` (copied by `scripts/init-data-repo.js`); keep
  `{{OWNER}}` and `{{KIT}}` placeholders in them.
