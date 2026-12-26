# Tags

A **tag** marks one piece of the archive as being about someone or something, with a comment:

```
{ "id": "t1x2ab-9f3k", "kind": "event", "person": "jane-doe", "day": "2019-06-12",
  "record": { "plugin": "messenger", "id": "inbox/janedoe_1/message_1.json:41",
              "time": "2019-06-12T18:02:33.000Z", "text": "we got the keys today! come see it" },
  "quote": "we got the keys today", "text": "Moved into the house on Elm Street.",
  "by": "agent", "at": "2026-11-21T14:03:11.000Z" }
```

Dossiers used to be sentences an agent wrote after reading a month. The sentence lost its link to the message it
came from, a correction had to be made wherever the fact had been copied, and making a dossier again meant
searching the whole archive. A tag is the fact with its link kept: who it is about, the day, the record it rests
on, the exact words, and one sentence of comment. What is made from tags (a dossier's `## From the record`
section, the list of compliments, what people said they want) is generated when it is read, the way a day's lines
are, so a tag corrected or dropped is corrected everywhere.

Tags live in the data repo's `meta/tags.jsonl`, one JSON object per line, the main checkout's also from a
worktree. They are not a source: no day line comes from them and no summary goes stale over them.

## What a tag holds

| Field | |
|---|---|
| `kind` | an open, lowercase word; the ones below to start with |
| `person` | a dossier slug. A name, handle or alias is resolved to it when the tag is written. |
| `topic` | a short lowercase word for lists that aren't about a person (`beliefs`, `health`, `house`). A tag has a person, a topic, or both. |
| `day` | the owner's local day it belongs to |
| `record` | the store record it rests on: plugin, id, time and how its text starts. Left out for a tag that rests on none (*unanchored*). |
| `quote` | exact words from that record |
| `text` | the comment: a sentence in the dossier's voice |
| `by`, `at` | who wrote it and when |
| `id` | short and unique: the second it was written and four random characters |

### Kinds

| Kind | For |
|---|---|
| `fact` | something true about a person: a job, a move, a diagnosis (the default) |
| `event` | something that happened involving them |
| `quote` | their words worth keeping |
| `said` | what the owner or someone else said about them |
| `want` | something they said they want, like or need |
| `met` | the owner saw them in person |
| `compliment` | praise of the owner; `person` is who said it |
| `position` | the owner's stated view on something; goes with a `topic` |

A new kind is just a new word (`tag.js` notes the first use, in case it was a slip). `want`, `compliment` and
`met` read as lists of their own, so a dossier shows them under their own small headings, apart from its
chronology.

### The record, and why a quote can be trusted

`--match "words"` finds the record of that day whose text holds the words, without regard to case, line breaks or
curly and straight quotes (`--plugin` narrows where to look). No record or several: the tag is refused, and the
candidates are listed. With `--quote`, the quote must be in that record's text, or the tag is refused with the
record's text shown, so **a quote in a tag is known to be verbatim**. Given `--quote` alone, the quote finds
the record.

What an agent reads is the dump, which is masked (identifiers, former names), so words are looked for in a
record's text both as the export has it and as the dump shows it, and the comment and the quote are masked before
they are written. Nothing that mustn't be copied into the archive reaches `tags.jsonl`, and rendering masks again,
so a masking rule added later reaches old tags too.

A tag keeps its record the way a reader comment does (`lib/comments.js`): plugin, id, time, and the start of the
text. Ids that are positions in an export move when a newer export arrives (plugins with `identity: 'content'`),
so the record is taken by its id only while its time and text still fit, and is otherwise looked for by plugin,
time and text. Every reader does that, so a dossier stays right after a re-read; `tag.js --check` writes the new
ids down and reports tags whose record is no longer in the store, or no longer holds the quote.

## When to tag, and when not

Tags are editorial. Write one when something is worth a line in a dossier or a list:

- a fact about someone that will still matter in a year (where they work, who they are with, a diagnosis, a move);
- something that happened with them that the dossier should remember;
- their own words when the words are the point;
- what they said they want (the wish list), their praise of the owner (the compliments), an in-person meeting;
- a position the owner states, under a `topic`.

Don't tag every mention, every message of a conversation, or what the day's summary already says well enough
and no dossier needs. One tag per fact: when the same thing is said three times, tag the clearest. Before
tagging in a period, read it with `source-dump.js … --days`, which prints the tags already there (below).

The hand-written top of a dossier is still written by hand: who the person is, the relationship, what to be
careful of. It is the reading of the tags, not a copy of them; revise it when the tags show it has gone out of date.

## Commands

```
node scripts/tag.js jane-doe 2019-06-12 "Moved into the house on Elm Street." --kind event \
     --match "got the keys" --quote "we got the keys today"
node scripts/tag.js jane-doe 2019-06-12 "Starts at the bakery in July." --quote "they offered me the job"
node scripts/tag.js jane-doe 2019-06-15 "Was at the lake that weekend." --kind met        # rests on no record
node scripts/tag.js 2021-03-02 "Thinks tipping should be built into prices." --topic beliefs --kind position --match "…"
node scripts/tag.js --file tags.jsonl          # one { "person", "day", "text", "kind", "match", "quote", … } per line
node scripts/tag.js --list [--person x] [--topic x] [--kind x] [--from 2019 --to 2019-06] [--dropped] [--json]
node scripts/tag.js --render compliment        # a kind as a Markdown list; also --person, --topic, --from, --to
node scripts/tag.js --drop <id> "why"
node scripts/tag.js --rename <old-slug> <new-slug>
node scripts/tag.js --check [--dry]
node scripts/dossier.js jane-doe [--tags-only] [--ids]
```

- **The person** is a dossier slug or anything that names exactly one: a canonical name, a handle or alias from
  `meta/aliases.json`, a dossier's title. Someone unknown is refused; `--new` takes a slug nobody has yet (write
  the dossier's top soon after). A tag on a topic alone starts with the day.
- **`--dry`** resolves, verifies and prints what would be written, and writes nothing.
- **`--file`** adds what it can and says each refusal with its line and reason; the exit status is 1 if any was
  refused. The same tag twice (same person, kind, day, record and words) is refused.
- **`--unanchored`** keeps a `--quote` that rests on no record (what the owner said to an agent); it is shown
  as resting on none.
- **`--by`** names the writer (default `agent`).
- **`--drop`** marks the tag dropped, with the reason; no reader shows it again, and `--list --dropped` does, so
  a later pass can see it was tagged once and why it was taken back.
- **`--rename`** moves every tag from one slug to another, for two dossiers that turned out to be one person.
- **`--render <kind>`** prints the list a kind makes: compliments by year with who said each, wants by person,
  positions by topic. `--list` prints the same tags with their ids and records.

Adding appends one line with one write, so several agents can add at the same moment. Dropping, renaming and
re-anchoring rewrite the file; leave those to one process at a time.

## How a dossier reads

A dossier is its file plus a generated section, and the file is never rewritten for it:

```
# Jane Doe
- **Relationship:** friend from school          ← people/jane-doe.md, written by hand
…

## From the record

### 2019
- 2019-06-12: Moved into the house on Elm Street. "we got the keys today" (Jane Doe, Messenger: Jane Doe, 14:02) — *Source: _raw/…*
- 2019-06-14: Starts at the bakery in July. "they offered me the job" (Messenger: Jane Doe, 09:30) — *Source: _raw/…*

### Wants
- 2019-06-13: A cast-iron pan for the new kitchen. "I'd love a cast-iron pan" (Messenger: Jane Doe, 10:00) — *Source: _raw/…*

### Met
- 2019-06-15: Was at the lake that weekend. (no record; noted by agent, 2026-11-21)
```

Each line is the day, the comment, the quote in quotation marks, the conversation (or the day line's label) with
the local time, and the citation as the day's own lines give it. `lib/tags.js` (`dossier()`, `dossierSection()`)
makes it, and every reader of dossiers uses that:

- `dossier.js <slug>` on the command line: the way to read a dossier, as `source-dump.js` is for a day;
- the MCP server's `read_archive` for `people/<slug>.md`;
- the viewer's person page, under the hand-written part, each date a link to its day;
- the search index (`build-index.js`): dossiers are split into passages as they read, so a tag is found under
  its person (`--kind person`). Tags on a topic alone are not indexed.

`source-dump.js <period> --days` prints the period's tags where they belong, as it does reader comments: a line
`> tag (jane-doe, event): the comment "the quote"` under the message or post the tag rests on, under the day line
of its conversation when the message isn't printed (`--days-only`), and at the top of its day when it rests on no
record. `--no-tags` leaves them out.

## Checking the code

`node scripts/check-tags.js` builds a small archive in the system's temp folder (a made-up chat export, three
dossiers, a pretend worktree) and runs all of the above against it, including eight processes adding at once and a
re-read of the export with every id shifted. It touches no real archive.
