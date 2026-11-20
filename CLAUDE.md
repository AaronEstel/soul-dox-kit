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
- **Keep parsers idempotent** and their line labels stable (the dedupe depends on them), mask with `maskPII`
  and `redactDeadnames` before writing, and file days by UTC.
- **Test against a data repo**: run scripts from a data repo (or from elsewhere with `SOULDOX_DATA` set) and check that a
  second run adds nothing.
- **New sources are plugins** in `sources/` (docs/plugins.md; `run-source.js --new <id>` starts one from
  `templates/source.example.js`). A plugin only reads the export into records; masking, day lines, the dump, search
  and the viewer are shared code in `scripts/lib/plugins.js`.
- **`source-dump.js` has two readers.** Agents read its default output, so keep that short: every word is paid
  for on each rollup. Scripts (`lib/message-chunks.js`, `orbit.js`) parse `--flat`, so keep that format as it is,
  or the search index re-embeds every message.
- **Readers get stored records** (`lib/store.js`: one SQLite file, `.souldox-index/archive.db`, in the data repo).
  A plugin's records are read from its export again when the plugin's file or a file it requires changes, when
  the config changes (apart from masking and other settings applied after records), or when the export does.
  The store is derived: never write anything there that can't be rebuilt from `_raw/` and the day files.
- Agent instructions for archives live in `templates/data-repo/` (copied by `scripts/init-data-repo.js`); keep
  `{{OWNER}}` and `{{KIT}}` placeholders in them.
