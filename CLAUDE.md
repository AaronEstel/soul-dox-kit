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
- Agent instructions for archives live in `templates/data-repo/` (copied by `scripts/init-data-repo.js`); keep
  `{{OWNER}}` and `{{KIT}}` placeholders in them.
