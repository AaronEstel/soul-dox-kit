# /rollup — Monthly and Yearly Timeline Summaries

Synthesize processed daily files into a monthly or yearly narrative.

## Usage
```
/rollup YYYY-MM      — write (or rewrite) the monthly summary for that month
/rollup YYYY         — write (or rewrite) the yearly summary for that year
/rollup              — list months/years that have daily data but no summary yet
```

A rollup can be re-run at any time as more data sources are ingested. It overwrites the existing file with a fresh synthesis.

**Don't wait for complete data.** Write summaries with whatever sources exist now; they get re-run as new sources land. `node {{KIT}}/scripts/rollup-status.js` lists months/years still to write and flags existing summaries as stale (a new source, or a source's entry count up 25%+). Work chronologically.

**Sparse periods:** months with fewer than 5 days of data get no monthly file, and years with fewer than 60 days get a yearly summary only, written straight from the daily files.

**A rollup includes the ingest.** Never summarize from daily-file stubs alone. Stubs like "Messenger: Jane Doe" or comments cut off with "…" are pointers, not content. Every rollup reads the full source data for the period and does the `/ingest` updates (dossiers, aliases, memory files, daily-file enrichment) before writing the summary.

---

## Monthly Rollup (`/rollup YYYY-MM`)

### Step 1 — Load the daily files and the full sources

Glob all `timeline/daily/YYYY-MM-*.md` for the given month. If none exist, report that and stop.

Then read the full raw content: `node {{KIT}}/scripts/source-dump.js YYYY-MM` prints every post, note, comment, tweet and message thread for the period in local time (redirect to a file under the gitignored `.claude/` folder if it's long, then read it all). If the daily files cite a source that `source-dump.js` doesn't cover yet, add an adapter for it first. Don't fall back to the stubs. For sources with their own reading rules (Claude/ChatGPT conversations, Discord DMs, Keep, Roam), follow `/ingest` Step 1.

Also read `memory/core-profile.md` and the dossiers of people who appear, for context and to avoid repeating known facts.

### Step 1b — Ingest updates

Following `/ingest` Steps 3 and 5, write:
- **Dossiers.** Everyone who will be listed in the year's "People of Note" must have a `people/` dossier; create it if missing, with a **First record:** line. Add new facts to existing dossiers. Passing mentions stay in the monthly People section only.
- **`meta/aliases.json`**: platform names for anyone with a dossier.
- **Memory files**: `core-profile`, `beliefs-values`, `relationships-overview`, `compliments`, `fandoms`, `skills-knowledge`. Correct existing claims the sources contradict.
- **Former names and pronouns**: run `node {{KIT}}/scripts/redact-deadname.js` (parsers copy former names from raw text; the names to replace are in `soul-dox.config.js` under `formerNames`; never write one yourself, even when quoting). In lines you touch, fix the pronouns of anyone whose pronouns have changed, bracketing the change (`[they are]`, `[them]`). Leave other people's pronouns alone.
- **Daily files**: give stub entries a one-line content summary after the bold label, keeping the label intact (e.g. `- **Messenger: Jane Doe**: plans the move-in — *Source…*`) so the parsers' dedupe still matches. Add events the parsers missed.

Write these directly; git keeps them reviewable. Report corrections, uncertain inferences and open questions to {{OWNER}} at the end. Hold back only what's speculative or sensitive enough that they should confirm it first.

### Step 2 — Synthesize

Read all daily files and the source dump in full. You are writing a narrative summary of the month, not a list. Look for:

- **Dominant activity patterns** — was it heavy on music production? coding? late nights? creative output?
- **Emotional or thematic texture** — what was {{OWNER}} clearly engaged with, wrestling with, celebrating?
- **Notable individual days** — any single day that stands out in density, emotion, or significance
- **People who appeared** — who was mentioned, in what context?
- **Fandom / creative engagement** — what media, games, creative projects were active?
- **Late-night sessions** — if multiple late-night timestamps appeared, note the pattern
- **Gaps** — if there are stretches of days with no data, note them (absence of data ≠ absence of life; other sources may fill them later)

Be honest about what the data shows vs. what it doesn't. Each source captures one slice of life; a quiet month in the data might be a busy month offline. Facebook exports only {{OWNER}}'s side of comment threads.

Use local dates. Daily files are filed by UTC, so late-evening events can sit in the next day's file; the source dump shows local time.

### Step 3 — Write the file

Write `timeline/monthly/YYYY-MM.md` using this format:

```markdown
# YYYY-MM — [Month Name] [Year]

## Summary

[2–4 sentences of narrative prose. What kind of month was this? What was {{OWNER}} doing and feeling?]

## Notable Days

- **YYYY-MM-DD** — [one-sentence highlight of what made this day notable]
- (list only days worth calling out, not every day)

## Themes & Patterns

- [bullet per pattern, e.g. "Heavy music production — 15+ song conversations across the month"]
- [e.g. "Frequent late-night sessions (past 2 AM on Nov 5, Nov 15, Nov 18)"]
- [e.g. "Recurring engagement with V for Vendetta / vigilante justice themes"]

## People

- [Name] — [brief note on how they appeared this month]
- (only include people who came up meaningfully, not passing references)

## Sources

Daily files: YYYY-MM-01 through YYYY-MM-30 (N days with data out of 30)
[Note any days with unusually rich data, or if data is sparse overall]
```

Omit any section that would be empty or trivially short (e.g. if nobody significant appeared, omit People).

### Step 4 — Stamp

Run `node {{KIT}}/scripts/rollup-status.js --stamp YYYY-MM`. It appends a hidden note recording the sources the summary was built from, which is what lets `rollup-status.js` detect staleness later.

Then refresh the search index so the new summary, dossiers and daily-file changes are searchable: `node {{KIT}}/scripts/build-index.js --quick`. During Step 1, `search_archive` (or `search-archive.js`) is a quick way to find how earlier months talked about the people and threads that come up.

---

## Yearly Rollup (`/rollup YYYY`)

### Step 1 — Load monthly summaries

Read all `timeline/monthly/YYYY-MM.md` that exist for the given year. For a yearly-only year (under 60 days of data), read the daily files and `node {{KIT}}/scripts/source-dump.js YYYY` instead, and do the Step 1b ingest updates here.

If monthly summaries are missing for some months but daily files exist, note those gaps (the user can run `/rollup YYYY-MM` to fill them before re-running the yearly).

Also read:
- `memory/core-profile.md`
- `memory/beliefs-values.md`

### Step 2 — Choose the "Year of X" title

Based on what the year's data shows, choose a short, slightly silly, affectionate title that captures the year's dominant spirit. Examples of the register:

- "Year of the Studio"
- "Year of the Midnight Song"
- "Year of Learning to Ask"
- "Year of Renovation and Resistance"
- "Year of the Quiet Rebuild"

The title should feel like something {{OWNER}} would enjoy reading back years from now — specific enough to evoke the year, playful enough to not take itself too seriously. Avoid clichés ("Year of Growth", "Year of Change").

### Step 3 — Write the file

Write `timeline/yearly/YYYY.md` using this format:

```markdown
# YYYY — [Year of X]

## The Year in Brief

[3–5 sentences of narrative prose. Arc of the year — how did it start, what defined the middle, how did it end? Write it as a small chapter of a life story.]

## Month by Month

| Month | Summary |
|-------|---------|
| January | [one-line] |
| February | [one-line] |
...

(Skip months with no data; note "no data" rather than omitting silently)

## Dominant Themes

- [theme] — [1–2 sentences expanding on it, drawing from specific months]
- (3–6 themes, not more)

## People of Note

- [Name] — [their presence and significance this year]

## Creative Output

[A paragraph on {{OWNER}}'s creative work this year — music, mods, writing, any other projects. If none documented, note the gap.]

## The Year's Signature Moment

[The single day, week, or event that best encapsulates what this year meant. Be specific — cite the date and what happened.]

## Sources & Coverage

Months with data: [list]
Months without data: [list]
[Which sources this year draws on, and what's notably missing]
```

Every name under "People of Note" must have a `people/` dossier. Then stamp: `node {{KIT}}/scripts/rollup-status.js --stamp YYYY`.

---

## Notes for the agent

- Rollup is synthesis, not extraction. You are writing a human-readable narrative, not a list of facts.
- The "Year of X" title is the soul of the yearly rollup — spend a moment on it. A flat or generic title defeats the purpose.
- If a month has very few daily files (1–3), the summary will be thin. Say so honestly rather than padding it.
- Do not invent events or feelings not present in the source files. You can note what seems emotionally significant, but ground it in actual content.
- After writing, confirm the file path and offer to run the next natural rollup (e.g., after writing November, note that December is next).
