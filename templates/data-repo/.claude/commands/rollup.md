# /rollup — Monthly and Yearly Timeline Summaries

Synthesize a month's or a year's days into a narrative.

## Usage
```
/rollup YYYY-MM      — write (or rewrite) the monthly summary for that month
/rollup YYYY         — write (or rewrite) the yearly summary for that year
/rollup              — list months/years that have daily data but no summary yet
```

A rollup can be re-run at any time as more data sources are ingested. It overwrites the existing file with a fresh synthesis.

**Don't wait for complete data.** Write summaries with whatever sources exist now; they get re-run as new sources land. `node {{KIT}}/scripts/rollup-status.js` lists months/years still to write and flags existing summaries as stale (a new source, or a source's entry count up 25%+). Work chronologically. A stale month is revised from what's new, not rewritten from everything: see "Revising a stale summary".

**Sparse periods:** months with fewer than 5 days of data get no monthly file, and years with fewer than 60 days get a yearly summary only, written straight from the days.

**A rollup includes the ingest.** Never summarize from stub lines alone. Stubs like "Messenger: Jane Doe" or comments cut off with "…" are pointers, not content. Every rollup reads the full source data for the period and does the `/ingest` updates (tags on what it says about people, dossiers, aliases, memory files, daily-file enrichment) before writing the summary.

---

## Monthly Rollup (`/rollup YYYY-MM`)

### Step 1 — Load the days and the full sources

One command prints everything for the month: `node {{KIT}}/scripts/source-dump.js YYYY-MM --days > .claude/dump-YYYY-MM.txt` (`.claude/` is gitignored). The file holds:

1. **The days**: each day of the month as it reads, with the `— *Source: …*` citations left off: the lines generated from the sources together with what the day's file holds (summaries, hand-written events, notes). This is the only place to read them: a file in `timeline/daily/` has just the hand-written part, and many days have no file. If there are no days, report that and stop.
2. **The full sources** in local time: every post, note, comment and tweet under its day, then each conversation under its own heading, with a line per day and `HH:MM Sender: text` under it (`^` in place of the sender means the same sender as the line above).

Both parts carry {{OWNER}}'s open comments from the viewer, each on a line starting `> comment <id> (who, date)`: indented under the day line or the message it is about, at the top of a day when it is about the whole day, and at the very top of the file when it is about the month's summary. The month's **tags** are there the same way, each on a line `> tag (person, kind): …` under the message it rests on (or at the top of its day): what is already recorded about people from this month, so you don't tag it twice.

`node {{KIT}}/scripts/stats.js threads YYYY-MM` shows at a glance which conversations fill the month and who said how much, which helps to know before reading. Read the file to the end, in pieces if it's long. Don't fall back to the stubs. Sources whose day lines already say everything (plays, purchases, searches, calendar) have no second copy under the full sources. Conversations with Claude, ChatGPT and Grok are there whole, both sides; read each to the end, since they often start as a small question and turn personal. `/ingest` Step 1 says what lies beyond the dump.

**Photos** (when the photos source is set up). The dump's `Photo`, `Video` and `Screenshot` entries are a day's sample of {{OWNER}}'s own camera roll, each with who's in it (named faces), place, album and a local model's caption. Use them for what the day looked like: who was there, where, events and trips, projects in progress, pets, food, the house. Give the day's `**Photos**` line a short summary (`annotate.js YYYY-MM-DD "Photos" "…"` puts it after the counts), and fold it into the monthly narrative. Captions describe; they don't know context, so read them against the messages around them, and when one looks wrong (a misnamed face, a misread scene) ask about it with `ask.js --photo <asset id>` (`source-dump.js YYYY-MM-DD --only=photos --ids` prints each entry's asset id). Don't identify unnamed people from their looks. For more than the sample: `source-dump.js YYYY-MM-DD --only=photos --all`. Monthly `Photos` lines count `other images` too (saved or received pictures); they're in the search index but not the dump, since the message records hold most of them.

Also read `memory/core-profile.md` and the dossiers of people who appear, for context and to avoid repeating known facts. Read a dossier with `node {{KIT}}/scripts/dossier.js <slug>`: it prints the hand-written file and then what the person's tags add, which the file alone doesn't hold.

Check what {{OWNER}} has already answered or flagged for the period: `node {{KIT}}/scripts/ask.js --list answered --from YYYY-MM --to YYYY-MM` (and `--list open` for questions still waiting, so you don't ask them again), plus the open comments, which the dump printed beside what they are about (`node {{KIT}}/scripts/comments.js --list open --from YYYY-MM --to YYYY-MM` lists them alone). Apply the answers and the comments in Step 1b and mark each one: `ask.js --applied <id> "what changed"` for an answer, `comments.js --resolve <id> "what changed and where"` for a comment.

### Step 1b — Ingest updates

Following `/ingest` Steps 3 and 5, write:
- **Tags, not sentences in dossiers.** What the month's sources say about a person goes in as a tag on the message that says it, as you read, rather than as a sentence written into their dossier: `node {{KIT}}/scripts/tag.js <person> YYYY-MM-DD "one sentence, in the dossier's voice" --kind event --match "words of the message" --quote "the exact words worth keeping"`. The person is a dossier slug, a name or a handle. `--match` finds the message on that day (add `--plugin discord` when several sources hold the words), and `--quote` must be in that message or the tag is refused, with the message's text shown: fix the quote rather than dropping it. Kinds: `fact` (a job, a move, a diagnosis), `event`, `quote` (their words), `said` (what {{OWNER}} or someone else said about them), `want` (something they said they want, like or need), `met` ({{OWNER}} saw them in person), `compliment` (their praise of {{OWNER}}), and `position` with `--topic` for a view {{OWNER}} states. Something with no message behind it (what {{OWNER}} told you, a day-level note) is a tag without `--match`. Write the month's tags into one file, a line each (`{"person": "jane-doe", "day": "2019-06-12", "kind": "event", "text": "Moved into the house.", "match": "got the keys", "quote": "we got the keys today"}`), and add them in one call: `node {{KIT}}/scripts/tag.js --file .claude/tags-YYYY-MM.jsonl` (`--dry` first shows what would be written). It adds what it can and names each one it refused with the reason; fix those and run the refused lines again. Tags are editorial: one for what a dossier should remember, not one per mention (`{{KIT}}/docs/tags.md` says when). A tag that turns out wrong: `tag.js --drop <id> "why"`.
- **Dossiers.** A dossier reads as its hand-written file plus a section generated from the person's tags (`node {{KIT}}/scripts/dossier.js <slug>`), so the file holds only its top: who they are, the relationship, what to be careful of, a **First record:** line. That part is still written by hand. Everyone who will be listed in the year's "People of Note" must have one; create it if missing (tag them with `--new` until it exists). Revise the hand-written part when the tags show it has gone out of date (a new job, a relationship that changed, a move), and don't copy tagged facts into it. Passing mentions stay in the monthly People section only.
- **`meta/aliases.json`**: platform names for anyone with a dossier.
- **Memory files**: `core-profile`, `beliefs-values`, `relationships-overview`, `compliments`, `fandoms`, `skills-knowledge`. Correct existing claims the sources contradict.
- **Former names and pronouns**: generated lines already have former names replaced (the names are in `soul-dox.config.js` under `formerNames`; never write one yourself, even when quoting). After writing, run `node {{KIT}}/scripts/redact-deadname.js` over the day files. In lines you write, use the pronouns people use now. To correct the words of a generated line (a pronoun in a quoted post), `annotate.js YYYY-MM-DD "Label" --materialize` puts it into the day file as it is; then edit it there, bracketing the change (`[they are]`, `[them]`). Leave other people's pronouns alone.
- **Day lines**: give stub lines a one-line content summary with `annotate.js`, which writes the line into the day file with your text after its bold label (e.g. `- **Messenger: Jane Doe**: plans the move-in — *Source…*`). Write the month's summaries into one file, a line each (`{"day": "2019-06-12", "label": "Messenger: Jane Doe", "text": "plans the move-in"}`, with `"match": "part of the line"` when the label comes more than once that day), and apply them in one call: `node {{KIT}}/scripts/annotate.js --file .claude/notes-YYYY-MM.jsonl`. It reports any it couldn't place. A line that already has a summary stands in the day file: edit it there (or `"replace": true`). Add events the sources missed, and notes, by editing the day file (create it with `# YYYY-MM-DD` and `## Events` if the day has none). Don't read a day file to see the day, and don't paste generated lines into one.

- **Day summaries**: see Step 1c. Every day of the month gets one; they are part of the rollup, not an extra.

Write these directly; git keeps them reviewable. Hold back only what's speculative or sensitive enough that {{OWNER}} should confirm it first.

**Questions go in the viewer, not the chat.** Whenever something is uncertain (a caption or label that looks wrong from the surrounding context, a name you can't place, a guessed date, an inference to confirm, something you held back), ask it with `ask.js` on the page it's about, quoting the line, with `--batch "YYYY-MM rollup"`; see "Open questions" in `CLAUDE.md`. Write your best reading into the files meanwhile and say in the question what you assumed. At the end, report the corrections you made and how many questions you asked, with a link to `#/questions?batch=…`, rather than listing them. Of the tags, say how many you added and list only what you could not tag (a fact with no message to rest on that you weren't sure enough of, a quote you couldn't find): the rest is in the dossiers.

### Step 1c — Day summaries

Having read the month, write each of its days up, one line of JSON per day in `.claude/days-YYYY-MM.jsonl`, and apply them in one call: `node {{KIT}}/scripts/day-summary.js --file .claude/days-YYYY-MM.jsonl`. It writes a `## Summary` section at the top of each day file (creating the file for a day that has none), which the viewer shows above the day and the dump prints first.

```
{"day": "2019-06-12", "summary": "…", "mood": "low", "why": "…", "notes": ["…"]}
```

- **`summary`**: one to three sentences on what the day was: what {{OWNER}} did, who with, what was on their mind, what changed. Written from the full sources, not from the stubs; plain and factual, the day's own words quoted where they carry it. Lead with what mattered, not with what was most recorded (a day of 300 page visits and one hard conversation is about the conversation). A day with only activity lines (plays, purchases, a calendar entry) gets one short sentence saying so; a day with nothing but a single trivial line can be skipped.
- **`mood`** and **`why`**: one of `rough`, `low`, `mixed`, `steady`, `good`, `great`, only when two or more things in the day point the same way (see `/ingest`, "Mood"); `why` names them. Leave both out otherwise: most days get none.
- **`notes`**: the other inferences `/ingest` lists under "Quantified Self signals" (an intimate evening, drinking or cannabis, a day spent with people or alone, something made, pain or illness, money stress), each a short hedged phrase. They go under the day's `## Notes`.

Each day's heading in the dump is followed by `(around the day: …)`: holidays, the weather where {{OWNER}} was living, the moon and sky, and when they seem to have been up (first and last thing recorded, and the quiet stretch of the night before). Use it as background: mention the weather, a holiday or the news only when the day's own sources show it mattered (snowed in, a power cut, an election night spent refreshing results), and treat the wake window as the estimate it is. It is worked out whenever the day is read, so don't copy it into notes; write a sleep note only when the day's words say more than the clock does ("up all night with the baby", a nap). `source-dump.js YYYY-MM --days --news` adds each day's headlines, for a month where the world was in the room.

When revising a stale month, summarize the days that have no summary yet (`day-summary.js --status YYYY-MM` counts them) and rewrite the ones the new material changes. A month whose days were never summarized needs the full dump for this, even when the monthly summary itself only needs revising.

### Step 2 — Synthesize

Read the days and the full sources (the file from Step 1) to the end. You are writing a narrative summary of the month, not a list. Look for:

- **Dominant activity patterns** — was it heavy on music production? coding? late nights? creative output?
- **Emotional or thematic texture** — what was {{OWNER}} clearly engaged with, wrestling with, celebrating?
- **Notable individual days** — any single day that stands out in density, emotion, or significance
- **People who appeared** — who was mentioned, in what context?
- **Fandom / creative engagement** — what media, games, creative projects were active?
- **Late-night sessions** — if multiple late-night timestamps appeared, note the pattern
- **Gaps** — if there are stretches of days with no data, note them (absence of data ≠ absence of life; other sources may fill them later)

Be honest about what the data shows vs. what it doesn't. Each source captures one slice of life; a quiet month in the data might be a busy month offline. Facebook exports only {{OWNER}}'s side of comment threads.

Days and times are {{OWNER}}'s local ones, in the day lines and in the source dump alike.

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

Run `node {{KIT}}/scripts/rollup-status.js --stamp YYYY-MM` (it takes several periods at once). It appends a hidden note recording the sources the summary was built from, which is what lets `rollup-status.js` detect staleness later.

Then run `node {{KIT}}/scripts/redact-pii.js` over what you wrote, and refresh the search index so the new summary, dossiers, tags and day lines are searchable: `node {{KIT}}/scripts/build-index.js --quick`. During Step 1, `search_archive` (or `search-archive.js`) is a quick way to find how earlier months talked about the people and threads that come up.

### Revising a stale summary

When `rollup-status.js` lists a month as stale, a source arrived or grew after its summary was written, and the line ends with the command that prints just that: `source-dump.js YYYY-MM --days --cites=<the new sources> --only=<their plugins>` (`--days-only` when the new material is all in the day lines). `--cites` narrows the day lines to the ones those sources wrote. Read the existing summary and the new material; do the Step 1b updates for what the new material shows (tags for what it says about people: the dump prints the ones the month already has), and Step 1c for the days it touches (and for every day, from the full dump, if the month's days have no summaries yet); and work it into the summary where it belongs: a new Notable Day, a changed theme, a person who now appears, the Sources line. Keep what's there unless the new material corrects it. Then stamp. Rewrite from the full dump only when the summary has no stamp, or the new material changes the month's story.

---

## Yearly Rollup (`/rollup YYYY`)

### Step 1 — Load monthly summaries

Read all `timeline/monthly/YYYY-MM.md` that exist for the given year. For a yearly-only year (under 60 days of data), read `node {{KIT}}/scripts/source-dump.js YYYY --days` instead (the days, then the full sources), and do the Step 1b ingest updates here.

If monthly summaries are missing for some months that have days (`rollup-status.js` lists them), note those gaps (the user can run `/rollup YYYY-MM` to fill them before re-running the yearly).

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
- If a month has very few days (1–3), the summary will be thin. Say so honestly rather than padding it.
- Do not invent events or feelings not present in the source files. You can note what seems emotionally significant, but ground it in actual content.
- After writing, confirm the file path and offer to run the next natural rollup (e.g., after writing November, note that December is next).
