# {{OWNER}}'s archive — Agent Instructions

This repo aggregates {{OWNER}}'s personal data from many sources into a structured, LLM-friendly archive.
The tools that build it live in a separate repo, soul-dox-kit, at `{{KIT}}`. Run them from this folder
(`node {{KIT}}/scripts/<script>.js`); they find this archive through `soul-dox.config.js`.

**Sources.** Every source is a plugin (`{{KIT}}/docs/plugins.md`). `node {{KIT}}/scripts/run-source.js` lists them and whether their exports are in `_raw/`; `run-source.js <id>` reads that source's export into the archive's store and says which day lines are new, changed or gone (`--dry` prints them and keeps nothing), and `run-source.js --all` runs every source whose export is there. It writes no day file: day lines are generated from the store whenever a day is read (see "Days" below). An export that comes back with less than it had loses nothing: the run says "N records an earlier read had are missing from this one; kept", and they go on making their lines from `_raw/kept/<id>.jsonl`. A read that lacks more than half of the last one is refused and changes nothing until `run-source.js <id> --keep` or `--accept` says which is meant (`/upkeep` explains when to use each). A source the kit doesn't have yet: `run-source.js --new <id>` starts a plugin in this repo's `sources/`.

**Upkeep.** `node {{KIT}}/scripts/upkeep.js` lists which exports are due for a fresh copy, which were requested and haven't arrived, and what the last scheduled run did; `upkeep.js --run` fetches what the kit can fetch itself and reads anything new in `_raw/` into the store (its day lines with it). {{OWNER}} sees the same on the viewer's Upkeep page and marks exports requested there (`meta/upkeep.json`). When an export has arrived and been unzipped, run the commands the list gives for it, then `/rollup` the months it made stale. What {{OWNER}} does in the viewer (reading, searches, comments, answers) is logged and becomes an **Archive viewer** day line.

**Counting.** For questions of amount, ask the store rather than reading: `node {{KIT}}/scripts/stats.js threads YYYY-MM` lists a period's conversations with who said how much, `stats.js person "Name"` the messages exchanged with someone by year and source, `stats.js labels YYYY-MM` what a period's day lines are made of, and `stats.js sql "SELECT …"` anything else (tables `records`, `lines`, `cites`).

**Reading a period.** `node {{KIT}}/scripts/source-dump.js YYYY-MM --days` prints a month's days (citations left off) and then the full text of its posts, notes and conversations; `source-dump.js YYYY-MM-DD --days-only` prints one day. That is how a day is read. **Never open a file in `timeline/daily/` to learn what happened on a day**: it holds only the lines someone wrote or changed, and most of a day isn't in it. `--only=<ids>` narrows the sources. `read_archive` on a day's path gives the whole day too.

**Search.** The `soul-dox` MCP server (`.mcp.json`) gives `search_archive` (meaning + keyword search over the timeline, summaries, dossiers and memory docs, with date and kind filters) and `read_archive`; from a shell, `node {{KIT}}/scripts/search-archive.js "question"`. Use it to find earlier mentions of a person, place or topic before writing a summary or dossier. Build the index once with `node {{KIT}}/scripts/build-index.js --messages` (it downloads a small embedding model the first time; `--messages` adds the full text of conversations and posts). Refresh it after a rollup or dossier pass with `build-index.js --quick` (markdown only) and after adding a source with `build-index.js`; it only embeds what changed.

**Around the day.** What no export wrote down is worked out or fetched for any date and shown beside it, without being a source (no day lines, nothing goes stale over it): the weather where {{OWNER}} was living, holidays, the moon and sky (with birth-chart transits when `context.birth` is set), the day's news from Wikipedia, and an estimate of when they were up, from the first and last things they did. `source-dump.js … --days` prints it under each day's heading as `(around the day: …)` (`--news` adds headlines), and the viewer shows it above the day. `node {{KIT}}/scripts/fetch-context.js` fetches the weather and news for days not yet saved, into `_raw/context/` (upkeep runs it); the places are in `soul-dox.config.js` under `context`. Use it as background in summaries, and say it only where the day's own sources show it mattered.

**Links.** `node {{KIT}}/scripts/fetch-links.js` saves what each link in the archive pointed to into `links/` (title, description, the start of the page; the Wayback Machine's copy when it's gone). `source-dump.js` prints that after each link. Run it after adding a source, then rebuild the index. In summaries, say what a shared link was about rather than pasting the URL.

## Project Goals
1. Build a day-by-day timeline of {{OWNER}}'s life, rolled up into monthly and yearly summaries
2. Maintain dossiers on the people in it
3. Maintain LLM-ready memory/context documents
4. Serve as a comprehensive personal data source

## Directory Structure
- `_raw/` — unprocessed exports (gitignored, may be large). Layout per source: `{{KIT}}/docs/sources.md`
- `timeline/daily/` — `YYYY-MM-DD.md`: what was written or changed by hand for that day (lines with a summary, events, notes). Not the whole day, and many days have no file: see "Days"
- `timeline/monthly/` — one `YYYY-MM.md` per month
- `timeline/yearly/` — one `YYYY.md` per year
- `people/` — one `firstname-lastname.md` per person
- `memory/` — LLM context documents (core profile, beliefs and values, relationships, skills, fandoms, compliments)
- `meta/` — `sources.md` (what's been collected and processed), `aliases.json` (handles → people), `comments.md` (reader comments), `questions.md` (agents' questions and the owner's answers)
- `sources/` — source plugins of your own, for exports the kit doesn't read (optional)
- `soul-dox.config.js` — everything personal the tools need: the owner's names and handles, time zone, identifier
  masking rules, former names, devices. Options: `{{KIT}}/templates/soul-dox.config.example.js`

## File Conventions

### Days (`timeline/daily/YYYY-MM-DD.md` and the generated lines)
A day is read from two places. Each source makes one line per item ("**Messenger: Jane Doe** (12 messages)", a
day's listening, a post's text); these are generated from the store and stand in no file. The day file holds only
what someone wrote or changed:
```
# YYYY-MM-DD

## Summary
[what the day was, in a sentence or three, written by a rollup]

**Mood:** [rough|low|mixed|steady|good|great] — [what it rests on; only when two or more things agree]

## Events
- [time if known] Description — *Source: [source file]*

## Notes
[inferences and anything that doesn't fit above]
```
The summary, mood and notes are written with `node {{KIT}}/scripts/day-summary.js` (`/rollup` Step 1c), never by pasting; `day-summary.js --status` counts the days that have one.
The day as it reads is the file plus every generated line the file doesn't already have (a line in the file with
the same bold label stands for the generated one). Read days with `source-dump.js`, never from the file.

- **To give a generated line a summary** (the usual edit): `node {{KIT}}/scripts/annotate.js 2019-06-12 "Messenger: Jane Doe" "plans the move-in"`.
  It puts the line into the day file with your text after the label, keeping its time, label, counts and citation
  (`- **Messenger: Jane Doe**: plans the move-in — *Source: …*`). When the label comes more than once that day,
  add `--match "part of the line"`. Many at once: `--file notes.jsonl`, one `{"day": "…", "label": "…", "text": "…"}`
  per line. `--replace` rewrites a summary that's already there; `--materialize` puts the line into the file as
  it is, to edit freely.
- **A line that already stands in the day file** (it has a summary, or was written by hand): edit the file. Keep
  the bold label and the citation as they are, or the generated line shows up beside yours.
- **An event of your own, or notes**: edit the file, creating it with its `# date` and `## Events` headings if the
  day has none. Cite a source for every event.
- Don't copy generated lines into day files otherwise, and don't delete a day file's line to "clean up": a line
  taken out of the file comes back as its generated form, without the summary.

Days are the owner's local days, and `[HH:MM]` times are on their clock.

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
The file is the hand-written part: who they are, the relationship, what to be careful of. What the sources say
about a person is recorded as **tags** on the messages that say it (`node {{KIT}}/scripts/tag.js <person>
YYYY-MM-DD "comment" --kind event --match "words of the message" --quote "exact words"`; the kit's `docs/tags.md`),
and a dossier reads as its file plus a `## From the record` section generated from them. Read one with
`node {{KIT}}/scripts/dossier.js <slug>` (or `read_archive`), not from the file alone, and don't copy the generated
lines into the file.

## Agent Guidelines
- When processing a source, add/update entries; do not overwrite existing ones unless correcting an error
- Always note the source file for any fact added to the timeline
- Keep daily entries factual and brief; summaries can be more narrative
- Update `meta/sources.md` when a source is fully processed
- If a date is uncertain, use the closest known date and note the uncertainty
- A rollup includes the ingest: read the full sources (`node {{KIT}}/scripts/source-dump.js YYYY-MM --days`), never just
  the stubs, and never the day files by themselves. See `.claude/commands/rollup.md` and `ingest.md`.
  `node {{KIT}}/scripts/rollup-status.js` lists what's missing or stale.

### Former names (deadnames)
When someone has rejected a former name, use their current name and pronouns everywhere, including in quotes and
in text copied from sources. The patterns go in `soul-dox.config.js` under `formerNames` (and nowhere else):
generated lines take them as they are made, and `node {{KIT}}/scripts/redact-deadname.js` goes over what the day
files hold, so run it after writing into them. Don't add former names to dossiers or
`meta/aliases.json`. This applies to deadnames, not ordinary name changes such as a married surname.

### Personal identifiers
Don't copy identifiers into the archive: email addresses, street and unit numbers, phone numbers, order and tracking
numbers, one-time or confirmation codes, card endings, account IDs, friend or game codes, meeting links and app
usernames. Generated lines are masked as they are made (`{{KIT}}/scripts/lib/pii.js`, with the personal rules in
`soul-dox.config.js` under `pii`; a new rule reaches every generated line the next time days are read). Run
`node {{KIT}}/scripts/redact-pii.js` after writing day files, summaries or dossiers. Street names, cities and
organizations' email domains are fine to keep.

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

### Open questions
When you aren't sure of something in the archive, ask {{OWNER}} in the viewer rather than in chat: they answer on the page itself, where they can see the context. Examples: a caption, tag or label that looks wrong from the surrounding context, a name you can't place, a guessed date, an inference to confirm, or something you held back.
```
node {{KIT}}/scripts/ask.js "Is 'Sam' here Sam Lee? I assumed so." --page 2019-06-09 --quote "Messenger: Sam" [--photo <asset id>] [--options "yes|no|someone else"] [--batch "2019-06 rollup"]
```
`--page` takes a date, a month, a year, `p/<slug>` or a path. Quote the line exactly as it appears on the page, so the viewer can mark it. Give `--photo` for questions about an image; the viewer shows it with its current caption. Add `--options` when a tap would answer it. Many questions at once: `--file q.jsonl`. They go into the main checkout's `meta/questions.md`, also from a worktree.

Before working on a period or dossier, run `ask.js --list answered` (narrow it with `--from/--to` or `--page`) and apply the answers. Then mark each one with `ask.js --applied <id> "what changed and where"`. Run `--list open` too, so you don't ask the same thing twice. To retire a question that no longer matters: `ask.js --drop <id> "why"`.

### Reader comments
`meta/comments.md` holds corrections and context left from the web viewer (`{{KIT}}/ui/`), one `## ` entry per
comment with the page it was left on and a `Status:` line. A comment can be about the whole page or about one
thing on it, named on the lines under `Status:`: `Line:` (a line of a day, as it read then), `Record:` (one raw
record behind that line: a message, a post, a purchase) or `Quote:` (the words selected in a summary, a dossier
or a line).

You mostly don't need to open the file. `source-dump.js YYYY-MM --days` prints the period's open comments where
they belong, each on a line starting `> comment <id> (who, date)`: indented under the day line or the message it
is about, at the top of a day for comments on the whole day (and ones whose line is gone, with the line quoted),
and at the top of the dump for comments on the month's or year's summary. Before editing a dossier or a doc, run
`node {{KIT}}/scripts/comments.js --list open --page p/<slug>` (or `--page memory/x.md`); `--list open` alone
shows everything waiting.

Apply each comment where it points (the summary of that line with `annotate.js`, the monthly or yearly summary,
a dossier, an alias), then mark it: `node {{KIT}}/scripts/comments.js --resolve <id> "what changed and where"`,
which sets `Status: resolved` and adds a `Reply:` line. If a comment can't be applied yet, leave it open, and ask
with `ask.js` if it needs an answer from {{OWNER}}.
