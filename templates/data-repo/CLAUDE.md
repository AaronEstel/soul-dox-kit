# {{OWNER}}'s archive — Agent Instructions

This repo aggregates {{OWNER}}'s personal data from many sources into a structured, LLM-friendly archive.
The tools that build it live in a separate repo, soul-dox-kit, at `{{KIT}}`. Run them from this folder
(`node {{KIT}}/scripts/<script>.js`); they find this archive through `soul-dox.config.js`.

**Search.** The `soul-dox` MCP server (`.mcp.json`) gives `search_archive` (meaning + keyword search over the timeline, summaries, dossiers and memory docs, with date and kind filters) and `read_archive`; from a shell, `node {{KIT}}/scripts/search-archive.js "question"`. Use it to find earlier mentions of a person, place or topic before writing a summary or dossier. Build the index once with `node {{KIT}}/scripts/build-index.js --messages` (it downloads a small embedding model the first time; `--messages` adds the full text of conversations and posts). Refresh it after a rollup or dossier pass with `build-index.js --quick` (markdown only) and after adding a source with `build-index.js`; it only embeds what changed.

**Links.** `node {{KIT}}/scripts/fetch-links.js` saves what each link in the archive pointed to into `links/` (title, description, the start of the page; the Wayback Machine's copy when it's gone). `source-dump.js` prints that after each link. Run it after adding a source, then rebuild the index. In summaries, say what a shared link was about rather than pasting the URL.

## Project Goals
1. Build a day-by-day timeline of {{OWNER}}'s life, rolled up into monthly and yearly summaries
2. Maintain dossiers on the people in it
3. Maintain LLM-ready memory/context documents
4. Serve as a comprehensive personal data source

## Directory Structure
- `_raw/` — unprocessed exports (gitignored, may be large). Layout per source: `{{KIT}}/docs/sources.md`
- `timeline/daily/` — one `YYYY-MM-DD.md` per day
- `timeline/monthly/` — one `YYYY-MM.md` per month
- `timeline/yearly/` — one `YYYY.md` per year
- `people/` — one `firstname-lastname.md` per person
- `memory/` — LLM context documents (core profile, beliefs and values, relationships, skills, fandoms, compliments)
- `meta/` — `sources.md` (what's been collected and processed), `aliases.json` (handles → people), `comments.md` (reader comments)
- `soul-dox.config.js` — everything personal the tools need: the owner's names and handles, time zone, identifier
  masking rules, former names, devices. Options: `{{KIT}}/templates/soul-dox.config.example.js`

## File Conventions

### Daily timeline entries (`timeline/daily/YYYY-MM-DD.md`)
```
# YYYY-MM-DD

## Events
- [time if known] Description — *Source: [source file]*

## Notes
[anything that doesn't fit above]
```
Parsers write one stub line per source item ("**Messenger: Jane Doe** (12 messages)"). Agents add a one-line
summary after the bold label (`**Messenger: Jane Doe**: plans the move (12 messages)`) and keep the label intact,
so the parsers' dedupe still matches. Days are filed by UTC.

### Person dossiers (`people/firstname-lastname.md`)
```
# Full Name
- **Relationship:** how {{OWNER}} knows them
- **First met:** [date/context]
- **First record:** [date — source]
- **Key facts:** ...
- **YYYY:** what happened that year
- **Notes:** [memories, personality, etc.]
```

## Agent Guidelines
- When processing a source, add/update entries; do not overwrite existing ones unless correcting an error
- Always note the source file for any fact added to the timeline
- Keep daily entries factual and brief; summaries can be more narrative
- Update `meta/sources.md` when a source is fully processed
- If a date is uncertain, use the closest known date and note the uncertainty
- A rollup includes the ingest: read the full sources (`node {{KIT}}/scripts/source-dump.js YYYY-MM`), never just
  the stubs. See `.claude/commands/rollup.md` and `ingest.md`. `node {{KIT}}/scripts/rollup-status.js` lists what's
  missing or stale.

### Former names (deadnames)
When someone has rejected a former name, use their current name and pronouns everywhere, including in quotes and
in text copied from sources. The patterns go in `soul-dox.config.js` under `formerNames` (and nowhere else); run
`node {{KIT}}/scripts/redact-deadname.js` after any parse. Don't add former names to dossiers or
`meta/aliases.json`. This applies to deadnames, not ordinary name changes such as a married surname.

### Personal identifiers
Don't copy identifiers into the archive: email addresses, street and unit numbers, phone numbers, order and tracking
numbers, one-time or confirmation codes, card endings, account IDs, friend or game codes, meeting links and app
usernames. Parsers mask these on write (`{{KIT}}/scripts/lib/pii.js`, with the personal rules in
`soul-dox.config.js` under `pii`); still run `node {{KIT}}/scripts/redact-pii.js` after any parse and after writing
summaries or dossiers. Street names, cities and organizations' email domains are fine to keep.

### Sensitive material
Don't hold back sensitive material: crises, health, relationship conflict, other people's troubles as they touched
{{OWNER}}'s life, and {{OWNER}}'s own uneasy confessions. Write it factually and briefly. If you do leave something
out, put a visible note where it would have gone saying what kind of thing was omitted, so {{OWNER}} can ask for it.
The identifier and former-name rules above still apply.

### Preferences
<!-- Edit these to taste; agents follow them. -->
- Intimate and sexual details: [include plainly in daily entries and summaries | summarize discreetly | leave out]
- Other people's private data on shared devices: back it up, but keep it out of the timeline unless {{OWNER}} says otherwise.

### Alias resolution
`meta/aliases.json` maps platform handles and alternate names to canonical people:
```json
{
  "dossier-slug": {
    "canonical": "Display Name",
    "dossier": "people/dossier-slug.md",
    "aliases": [{ "name": "handle", "platform": "Discord|Twitter|Reddit|Phone contacts (Pixel)|..." }]
  }
}
```
When you meet an unrecognized name or handle, check this file first. When you discover a new alias, add it here
rather than hardcoding it in a script. Platforms starting with "Phone contacts" let a first-name-only phone contact
resolve to the person. When creating a dossier, add an entry if any handles or alternate names are known.

### Reader comments
`meta/comments.md` holds corrections and context left from the web viewer (`{{KIT}}/ui/`), one `## ` entry per
comment with the page it was left on and a `Status:` line. Before ingesting or rolling up a period, or editing a
dossier, check it for open comments about those pages. After applying one, change `Status: open` to
`Status: resolved` and add a `Reply:` line saying what changed.
