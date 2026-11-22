# Soul Dox kit

Tools for turning your own data exports (Facebook, Google, Twitter, Discord, Spotify, old phones, and dozens more)
into a private, day-by-day archive of your life that you and an AI agent can read: daily timeline files, monthly
and yearly narrative summaries, dossiers on the people in it, and "memory" documents that give an LLM real
context about you. A small web viewer browses all of it.

The kit holds no personal data. Your archive lives in a separate **data repo** that you keep private; the kit's
scripts find it and read everything personal (your names, handles, time zone, identifier-masking rules) from the
`soul-dox.config.js` at its root.

```
soul-dox-kit/            ← this repo: parsers, agent instructions, viewer (shareable)
my-archive/              ← your data repo (private)
  soul-dox.config.js     ← your personal settings
  _raw/                  ← the exports you download (never committed)
  timeline/daily/        ← what you and the agent write for a day; the rest of a day is generated from the exports
  timeline/monthly/, timeline/yearly/   ← written by the agent
  people/, memory/, meta/
```

## Quick start

1. **Create your archive.** `node scripts/init-data-repo.js ../my-archive --owner "Jane" --git`
2. **Fill in `soul-dox.config.js`** (your display names, handles, time zone). Every option is documented in
   `templates/soul-dox.config.example.js`.
3. **Request your exports.** [docs/sources.md](docs/sources.md) lists every supported source, how to request
   it, and where to unpack it under `_raw/`. Some take weeks, so request them all now.
4. **Parse.** From your data repo: `node ../soul-dox-kit/scripts/run-source.js` lists every source and whether
   its export is there; `run-source.js --all` reads all that are (or `run-source.js <id>` one) into the
   archive's store, and says which day lines are new. The lines are generated from there whenever a day is read;
   the day files in `timeline/daily/` hold only what you or an agent write. Re-run it whenever another export
   arrives. Nothing is lost when an export comes back with less than it had (a service deleted old activity, a
   chat is gone): the records it no longer has are kept in `_raw/kept/` and go on making their lines.
5. **Roll up.** Open Claude Code (or another agent) in your data repo. Its `CLAUDE.md` and the `/rollup` and
   `/ingest` commands tell it how to read each month's full sources (`source-dump.js YYYY-MM --days` prints a
   month's days and every conversation and post in it), update the dossiers and memory files, and write
   the monthly and yearly summaries. `node ../soul-dox-kit/scripts/rollup-status.js` shows what's missing
   or stale as new sources arrive.
6. **Browse.** `node ../soul-dox-kit/ui/server.js` from your data repo (see [ui/README.md](ui/README.md)).
7. **Search.** `node ../soul-dox-kit/scripts/build-index.js` indexes the archive for search by meaning and
   keywords; `search-archive.js "question"` searches it, and the data repo's `.mcp.json` gives an agent the same
   search as a tool. See [Search](#search).

Node 22.13 or later (the archive's store and some parsers use the built-in `node:sqlite`). `npm install` adds the
packages the Bluesky parser and the search need.

## Search

`build-index.js` splits the archive into passages (each day's events, each section of a summary, each dossier,
the memory documents; with `--messages`, also the full text of every conversation, post and note that
`source-dump.js` can print) and embeds them with a small local model (bge-small-en-v1.5 through transformers.js).
The model downloads once (130–200 MB) into the kit's `.cache/`; after that nothing leaves your machine. On
Windows it uses the GPU through DirectML when there is one (an archive of 20,000 passages takes about three
minutes; on the CPU, about an hour). Re-runs only embed passages that changed.

A search ranks passages by meaning and by keywords (BM25) and merges the two, so "when did I first talk about
moving" finds the passages that say it in other words, and a name finds every passage that contains it.
`"Quoted phrases"` must match exactly; `--from`/`--to` and `--kind` narrow it. `scripts/mcp-archive.js` serves
the same search, plus reading archive files, to MCP clients such as Claude Code and Claude Desktop. The viewer's search page has it too ("By meaning").

The index (`.souldox-index/` in the data repo) holds the archive's text, so it's gitignored like `_raw/`.

## Counting

Every source's records are also kept in one SQLite file, `.souldox-index/archive.db`, rebuilt from `_raw/`
whenever an export changes. `node ../soul-dox-kit/scripts/stats.js` answers from it: `threads 2019-06` lists the
month's conversations with who said how much, `person "Jane Doe"` the messages exchanged with someone by year
and source, `sources 2019` what each source holds, and `sql "SELECT …"` anything else.

## Keeping it current

An archive goes stale as soon as the exports stop. `node ../soul-dox-kit/scripts/upkeep.js` lists every export the
kit knows how to read with when you last fetched it, how far its data reaches in the timeline, and when a fresh
one is due (Takeout every three months, ChatGPT every two, and so on; change any of it under `upkeep.exports` in
your config). The viewer's **Upkeep** page shows the same list by who has to act: exports to request, with a link
to the service's export page and a button for "I've requested it"; exports you're waiting on; questions and
comments still open; your own reminders; and what runs by itself.

What can be fetched without you is: `upkeep.js --run` reads photos from Immich, Claude Code's prompts before the
transcripts are deleted, the browsers' history databases, a Bluesky repository, DeviantArt and Steam through their
APIs, and the viewer's own activity log; then it reads anything new in `_raw/` into the store (so an export you
unzipped is picked up, and its day lines with it), masks identifiers, saves new links and refreshes the search
index. It never commits.
`scripts/install-upkeep.ps1 -Data <archive>` runs it daily as a Windows scheduled task; on other systems, call
`node scripts/upkeep.js --run` from cron in your data repo.

`_raw/` is in no repository, so it needs a copy of its own: with `backup.remote` set in the config to an
[rclone](https://rclone.org) remote, `scripts/backup-raw.js` mirrors it there on every upkeep run, keeping what
later runs change or delete under `_versions/`.

Reading, searching, commenting and answering questions in the viewer is itself recorded
(`_raw/viewer/activity.jsonl`) and becomes an **Archive viewer** line on each day you used it.

A comment is how you correct the archive: leave one on a whole page, on one line of a day, on one raw record (a
message, a photo, a purchase) or on a few words you select in a summary or a dossier. They land in
`meta/comments.md` as plain text, and the agent finds the open ones beside what they are about when it reads the
period (`source-dump.js … --days`), applies them and marks them resolved (`scripts/comments.js`).

## Links

Links rot. `fetch-links.js` visits every link in the days and in the messages and posts `source-dump.js`
prints, and saves what each one was in the data repo's `links/`: title, site, description, publish date and the
first 1,500 characters of the page. A page that's gone (or refuses the visit, or redirects to a home page) is
taken from the Wayback Machine's copy closest to the day the link was first shared; YouTube videos are read
through YouTube's oEmbed. It never visits links that might sign in or act (logins, resets, unsubscribes,
confirmations, invites, tokens), private documents and shares, social-network posts and profiles, maps and house
listings (they hold addresses), bare media files or local addresses. It's polite (one request per site at a time,
the Wayback Machine slower still) and resumable; the first run over a big archive takes hours. `source-dump.js`
then prints each link's title and description after it, the search index gets a passage per link, and the viewer
shows them under the link.

## How it fits together

See [docs/architecture.md](docs/architecture.md): how a day is made from its file and the generated lines, identifier masking,
former-name redaction, alias resolution, staleness tracking, and how the agent's rollups work. To add a source
of your own, write a plugin: `run-source.js --new <id>` starts one in your data repo's `sources/`, and
[docs/plugins.md](docs/plugins.md) explains it.

After updating the kit, `node ../soul-dox-kit/scripts/init-data-repo.js --update` (from your data repo) brings
its `/rollup` and `/ingest` commands up to date with the kit's. Your own rules belong in the data repo's
`CLAUDE.md`, which the update leaves alone.

## Privacy

- Your data repo should be private. `_raw/` and `.env` are gitignored.
- Parsers mask identifiers on write (emails, phone numbers, street numbers, codes, order and tracking numbers,
  card endings, app usernames), with your own rules from the config added.
- Former names (deadnames) are replaced everywhere, from patterns that live only in your config.
- Contributing back to the kit: keep personal details out. New personal knobs go in `scripts/lib/config.js`
  with a default and an example in `templates/soul-dox.config.example.js`, and `scripts/check-kit-leaks.js`
  (run from your data repo) searches the kit for your archive's names, handles and places before you commit.

## License

MIT. See [LICENSE](LICENSE).
