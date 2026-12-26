# /ingest — Monthly Source Ingestion

Process one month of parsed source data and extract facts into the Soul Dox knowledge base.

## Usage
```
/ingest YYYY-MM [source]
/ingest next
```
- `YYYY-MM` — the month to process (e.g. `2024-03`)
- `next` — automatically find and process the next uningested month
- `source` — optional filter: `claude`, `chatgpt`, etc. Defaults to all available.

If no arguments given, list months that have parsed-but-not-ingested content.

### Resolving `next`

1. Read `meta/sources.md` and extract all months listed as ingested (look for patterns like `Ingested: YYYY-MM` or `[month YYYY-MM ingested...]` in the Notes column)
2. `node {{KIT}}/scripts/rollup-status.js` shows which months have days (a month's days aren't all files in `timeline/daily/`: most lines are generated)
3. The next month = earliest month with days that isn't in the ingested list
4. Announce which month you're processing ("No month specified — next uningested month is YYYY-MM. Processing…") then proceed normally

---

## Workflow

### Step 1 — Load the month

Start with `node {{KIT}}/scripts/source-dump.js YYYY-MM --days > .claude/dump-YYYY-MM.txt`, which prints the month's days as they read (citations left off; don't read the files in `timeline/daily/` instead, they hold only what was written by hand) and then the full content of every source that has more than its day lines: posts, notes, comments, texts and every message thread, in local time. Read it to the end. `--only=<plugin ids>` narrows it to some sources; `node {{KIT}}/scripts/run-source.js` lists the ids.

**{{OWNER}}'s comments** from the viewer are in the dump too, each on a line starting `> comment <id> (who, date)`: indented under the day line or the message it is about, at the top of a day when it is about the whole day, at the top of the file when it is about the month's summary. Apply each one as you go and mark it with `node {{KIT}}/scripts/comments.js --resolve <id> "what changed and where"`.

**The month's tags** are printed the same way, each on a line `> tag (person, kind): …` under the message it rests on, or at the top of its day: what earlier passes already recorded about people from this month. Don't tag those again.

**AI conversations** (Claude, ChatGPT, Grok) are in the dump whole, both sides, each under its title and the day it began. Read every one to the end, whatever its title: conversations often start as one thing and become something entirely different, and the personal turn may come late.

Beyond the dump:
- **Google Keep**: long notes are also saved whole in `memory/keep/`.
- Other sources: the day line is the whole record. `meta/sources.md` says where each source's files are.

### Step 2 — Read current knowledge base

Before extracting anything, read:
- `memory/core-profile.md`
- `memory/beliefs-values.md`
- `memory/skills-knowledge.md`
- `memory/relationships-overview.md`
- `memory/fandoms.md`
- The dossiers of people mentioned in the month's conversations, each with `node {{KIT}}/scripts/dossier.js <slug>`: the hand-written file, then what the person's tags add (the file in `people/` alone lacks that part)

This is essential — do not propose adding facts that are already there.

### Step 3 — Extract proposed updates

Go through each conversation/document and identify facts worth extracting. For each finding, note:
- The **target file** (which memory/, people/, or timeline/ file it belongs in)
- The **proposed addition** (exact text to add)
- The **source** (conversation name + UUID or document name)
- The **confidence** (clear fact vs. inferred/uncertain)

#### What to extract

**→ memory/core-profile.md**
New identity facts, health updates, housing/life situation changes, diet, relationships status

**→ memory/beliefs-values.md**
Stated positions, philosophical shifts, spiritual practices, ethical stances

**→ memory/skills-knowledge.md**
New tools learned, projects started, technical skills demonstrated, creative work

**→ memory/relationships-overview.md**
Relationship dynamics, community context, mentions of conflicts or closeness

**→ tags** (what the sources say about a person)
A fact about someone, something that happened with them, their words worth keeping, what they said they want, an in-person meeting: not a sentence written into their dossier, but a tag on the message that says it, written as you read:

```
node {{KIT}}/scripts/tag.js jane-doe 2019-06-12 "Moved into the house on Elm Street." --kind event --match "got the keys" --quote "we got the keys today"
```

`--match` is any words of the message (the tag is refused when no message of that day holds them, or several do: give more words, or `--plugin`); `--quote` is checked against that message and refused if it isn't there word for word, with the message's text shown, so correct it rather than leave it out. Kinds: `fact`, `event`, `quote`, `said`, `want`, `met`, `compliment`, and `position` with `--topic` for {{OWNER}}'s own stated views. A month's worth goes in one file and one call (`tag.js --file .claude/tags-YYYY-MM.jsonl`, a `{"person", "day", "kind", "text", "match", "quote"}` object per line; `--dry` to see first). Tag what a dossier should remember, not every mention; `{{KIT}}/docs/tags.md` has the whole of it. The dossier shows the tags under `## From the record` whenever it is read, with the quote and the citation.

**→ people/firstname-lastname.md** (create if missing)
Only the hand-written top of a dossier: who the person is, the relationship, what to be careful of, a **First record:** line (date + source). It is still written by hand, for any named person who matters this month (always anyone who'll appear in the year's "People of Note"), and revised when the person's tags show it has gone out of date. Facts and events go in as tags, not here. Add their platform names to `meta/aliases.json`.

**→ the day's lines** (enrichment + blurb updates)
Significant personal events worth more than the generated one-liner — moves, health events, major decisions, emotional milestones. Not every conversation needs enrichment. A summary on a generated line goes in with `node {{KIT}}/scripts/annotate.js YYYY-MM-DD "Label" "summary"` (or many at once from a file; see `CLAUDE.md`, "Days"); an event of your own is added to `timeline/daily/YYYY-MM-DD.md` under `## Events`, creating the file with its `# YYYY-MM-DD` and `## Events` headings if the day has none.

Also give a summary to any entry where the generated text is weak — this happens when the conversation had no summary and the source fell back to the raw first message (e.g. "hi!" or a mid-sentence technical query). Add a one-line description of what the conversation was actually about. Leave alone blurbs that are already clear and accurate.

**→ memory/compliments.md**
Compliments and genuine positive feedback from real people — not AI responses, not self-assessment. Look for: praise of {{OWNER}}'s art, creative work, personality, or skills; gratitude; expressions of admiration; positive reactions to something {{OWNER}} made or did. Direct quotes preferred over paraphrase. Add a row to the table with date, person, source, and the quote or a close summary. When in doubt about whether something counts, include it. Tag it as well (`tag.js <who said it> YYYY-MM-DD "what they praised" --kind compliment --quote "their words"`), which puts it in their dossier and in `tag.js --render compliment`.

**→ memory/fandoms.md**
Any fandom, game, book, TV show, or film that {{OWNER}} is actively engaging with — fan songs, fan fiction, mods, repeated references. Note the first-seen date and the nature of the engagement. Check the existing table first to avoid duplicates. If the work isn't in the table yet, add a row.

#### What NOT to extract
- Time-sensitive "top of mind" content that will stale quickly (e.g. "currently debugging X")
- Pure work/technical content with no personal dimension
- Facts already present in the target files
- Speculation or things that are clearly minor

---

### Quantified Self signals

{{OWNER}} is interested in finding patterns in the data — not just recording events but synthesizing behavioral signals from the aggregate. When ingesting a month, look across all sources together and write them with the day's summary: one line of JSON per day (`{"day": "…", "summary": "…", "mood": "low", "why": "…", "notes": ["…"]}`), applied with `node {{KIT}}/scripts/day-summary.js --file <file>` (`/rollup` Step 1c has the whole of it). The mood goes into the day's `## Summary`, the notes under its `## Notes`. Use hedged language ("estimated", "suggests") — these are inferences, not facts.

#### Sleep / wake time
Worked out, not written: whenever a day is read, the kit's `lib/day-stats.js` finds the long quiet stretch of the night before in the clock times of what {{OWNER}} did (messages sent, pages opened, things played) and gives the first and last thing seen, with Google Fit's sleep when it recorded one. It shows on each day's `(around the day: …)` line in the dump and above the day in the viewer, and it changes as sources arrive. It is an estimate from absence (quiet means nothing recorded, not asleep), so read it against the day: where the day's own words say more ("didn't sleep", a nap, up with the baby at 3), put that in `notes`. Don't copy the estimate itself into a note.

#### Mood
When there's enough signal, give the day a mood: one of `rough`, `low`, `mixed`, `steady`, `good`, `great` (a fixed set, so moods can be counted and charted), with `why` naming what it rests on. Use only when you have 2+ corroborating signals — a single data point isn't enough. Example:
> `"mood": "low", "why": "venting in Discord, melancholic Spotify playlist, low step count"`

Signals to look for:
- **Tone of conversations** — venting, distress, frustration vs. excited, playful, celebratory
- **Spotify** — heavy dark/slow music (low mood) vs. upbeat/high-energy (elevated mood). Look at playlist names and genre clusters, not individual songs.
- **Activity level** — very low step count + minimal social activity can correlate with low mood, especially alongside other signals
- **Sleep disruption** — late nights or apparent oversleeping in combination with other signals
- **Explicit statements** — if {{OWNER}} directly states how they're feeling in any source, that takes priority over inferred signals
- **Absence of the usual** — if someone who's normally very active on Discord goes quiet for several days, that's worth noting

Don't infer mood from a single grumpy message or one sad song. Reserve mood notes for days where multiple signals converge.

#### Intimate activity
Note when it's reasonably clear from conversation context that {{OWNER}} had a sexual or romantically intimate encounter — phrasing like "last night was great," waking up with someone, explicit references, or similar context in DMs or chat logs. This is a legitimate life event for a personal archive. Use understated language:
> *Likely intimate evening with [person]*

Don't speculate if it's ambiguous. Only note when the inference is fairly clear from context, and always attribute to a specific person if known. File under `## Notes` on the relevant daily entry, not in the Events section.

#### Other patterns worth noting
- **Substance use** — mentions of drinking, cannabis, etc. in chat logs. Note factually, not judgmentally.
- **Social vs. solitary** — days with lots of IRL social context (calendar events, mentions of being out) vs. days that appear to be fully solitary
- **Creative output** — days where {{OWNER}} made something (art, music, writing, code for personal projects). These are worth flagging in `## Notes` even if the auto-parser caught the source event.
- **Health events** — pain, illness, medical appointments mentioned in any source
- **Financial stress or notable purchases** — large orders in Play Store/Amazon history, mentions of money stress in conversations

---

### Retroactive context

Sometimes a conversation or entry from this month reveals something about a *different* time — a past event described in retrospect, a memory surfaced, a "that was six months ago" reference. When this happens:

1. **Identify the referenced date** (exactly if stated, approximately if vague — "last winter" → check surrounding context for clues)
2. **Go back and add a note** to the relevant `timeline/daily/YYYY-MM-DD.md` or `timeline/monthly/YYYY-MM.md` file, clearly marked as retrospective:
   > `- [Retrospective context from YYYY-MM-DD conversation]: {{OWNER}} described this period as...`
3. **Flag it in your review output** so {{OWNER}} can confirm before you write it

This is especially valuable for emotionally significant events that happened before the chat logs began, or before a given platform was active. A 2024 conversation saying "I've been dealing with this since 2019" is worth going back to 2019 to note.

---

### Step 4 — Present for review

When ingest runs as part of `/rollup`, write the changes directly (git keeps them reviewable), then report corrections, uncertain inferences and open questions at the end. Of the tags, report how many were added and only what you could not tag. Hold back for confirmation only what's speculative or sensitive. When `/ingest` is run on its own, present first. Group all proposed changes by target file. For each:

```
### people/jane-doe.md  [NEW FILE]
Source: "Planning the move" (2026-03-20)
---
# Jane Doe
- **Relationship:** [unknown — mentioned as helping with the move]
- **First record:** 2026-03-20 — "Planning the move"

### tags  (as `tag.js --file … --dry` prints them)
jane-doe  2026-03-20  event  Lent a truck for the move. "Jane says we can have the truck all weekend"
```

Show all proposed changes, then ask:
> "Ready to write these changes? You can say yes to all, list specific ones to skip, or ask me to revise any of them."

### Step 5 — Write confirmed changes

After confirmation, write each approved change. For existing files, append cleanly into the right section. For new files, create with proper frontmatter. Never overwrite existing content unless explicitly correcting an error.

### Step 6 — Update ingestion log

Append to `meta/sources.md` notes column for the relevant source:
`[month YYYY-MM ingested YYYY-MM-DD]`

---

## Notes for the agent

- Be conservative. A missed fact can be added later; a wrong fact written confidently is harder to clean up.
- When a person is mentioned ambiguously (first name only, or a pronoun), don't create a dossier or tag a guess — note it in your review output so the user can clarify.
- The Claude `memories.json` is already synthesized — don't re-extract facts that clearly came from there.
- Prefer adding to existing sections over creating new ones unless there's a clear structural gap.
- The days (`source-dump.js … --days`) are the aggregate view. When a line cites `Source: _raw/...`, that's where full content lives. Don't just read the stub — go read the source when the content matters.
- QS signals are inferences, not recorded facts: the mood goes in the day's `## Summary` and the rest in its `## Notes` (both through `day-summary.js`), never in `## Events`.
- Before adding a fact to a dossier or memory file, `search_archive` (or `node {{KIT}}/scripts/search-archive.js "..."`) shows whether it's already recorded and where. When the ingest is done, refresh the index: `node {{KIT}}/scripts/build-index.js` (add `--quick` if no source was added or re-parsed).
