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

- **Run from the data repo.** `scripts/lib/paths.js` finds it (`SOULDOX_DATA`, else the nearest folder with
  `soul-dox.config.js`), and `_raw/` (also from a worktree, whose `_raw/` lives in the main checkout).
- **Idempotent.** A parser re-run on the same export adds nothing. Most dedupe on the line's bold label (and
  time), so a summary added after the label later doesn't cause a duplicate. Keep labels stable.
- **Days are UTC**; times in lines are `[HH:MM]` UTC. `source-dump.js` prints a period's full content in your
  local time (`timezone` in the config), which is what the agent reads.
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

## Staleness

Every summary ends with a hidden stamp: `<!-- rollup: {"date":…,"days":…,"sources":{…}} -->`, the sources and
line counts it was built from. `rollup-status.js` compares the stamps with the current daily files and lists
summaries that are missing, or stale because a new source arrived or a source grew by 25%+.
`rollup-status.js --stamp YYYY-MM` refreshes a stamp after the summary is rewritten.

## The agent's job

The agent instructions live in the data repo (from `templates/data-repo/`): `CLAUDE.md` for the archive's rules,
and `.claude/commands/rollup.md` and `ingest.md` for the monthly and yearly work. The key rule: **a rollup
includes the ingest.** Stubs are pointers; every summary is written from the full sources for the period.
