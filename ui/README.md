# Soul Dox viewer

A local web app for reading the archive: the life timeline at year, month and day zoom, the people dossiers, the memory and life docs, and full-text search across all of it. It tracks what each reader has seen and flags what changed, takes comments that land in `meta/comments.md` for agents to act on, and collects answers to agents' questions (`meta/questions.md`). It never edits the archive itself.

No dependencies. From your data repo (the folder with `soul-dox.config.js`):

```
node ../soul-dox-kit/ui/server.js
```

or from anywhere with `SOULDOX_DATA` set to the data repo. It serves the archive it is started from: to look at a worktree of the data repo, start it from inside the worktree. Days are read from the kit's store (`scripts/lib/store.js`), which needs Node 22.13 or later.

Then open <http://localhost:7778>. It indexes the archive at startup (a few seconds) and re-indexes itself within a couple of seconds whenever a file under `timeline/`, `people/`, `memory/`, `life/` or `meta/` changes, and within a few more when the store does, so it stays current while ingest and rollup agents are writing.

## Where a day comes from

A day page shows the *merged day* (`docs/architecture.md`): the day file `timeline/daily/YYYY-MM-DD.md`, which holds only what someone wrote or changed (a line given a summary, a hand-written event, notes), with every other line generated from the source plugins' records in the store. Many days have no file at all and are still days here, in every count, list and search. Summaries, dossiers and docs are read from their markdown files as before.

The viewer notices changes two ways. Day files and the other markdown are watched. The store is glanced at every five seconds for a change another process made to it: `run-source.js`, the nightly `upkeep.js --run`, or any kit command run from the archive. Either way only the days that read differently are read again.

The viewer never reads an export itself, since that can take minutes. If an export under `_raw/` is newer than the store (a fresh download nothing has read yet), or a masking rule or former name was added to the config, the viewer goes on showing the days as the store last had them, and catches up by itself as soon as a kit command brings the store up to date (`node scripts/run-source.js <id>`, `--all`, or a reader such as `rollup-status.js`). If the store is busy with another process's write, the viewer waits two seconds at most, shows the days as last merged, and tries again fifteen seconds later. With no store yet (a new index folder), days show only what their files hold, and the Timeline page says so.

## Upkeep and the activity log

The **Upkeep** page (`#/upkeep`) shows what's waiting on someone: exports due for a fresh copy (with the service's
export page and an "I've requested it" button), exports requested and not yet arrived, open questions and comments,
your own reminders, and the jobs the kit runs by itself with what the last run did. It reads
`scripts/lib/upkeep.js`; what you decide there is kept in the archive's `meta/upkeep.json`.

Reads, searches, comments, answers and tag changes are appended to `<raw>/viewer/activity.jsonl`, one JSON line
each with the time and the login. `sources/viewer.js` turns the owner's lines into an **Archive viewer** entry on
each day; other readers' activity stays in the log and out of the timeline.

## What's in it

| Page | What it shows |
|---|---|
| **Timeline** (`#/`) | The whole record as a year × month grid colored by how much was recorded, with a dot on months that have been rolled up. Stat tiles, "on this day", most-mentioned people, where the data comes from. |
| **Year** (`#/y/2019`) | A day-by-day heatmap for the year (color by all events, or by one source), month chips with summary status, the yearly summary with every date and dossier name linked, notable days collected from the monthlies, people and sources for the year. |
| **Month** (`#/m/2019-06`) | A calendar colored by events per day, ★ on the notable days named in the monthly summary, the summary itself, people and sources for the month. |
| **Day** (`#/d/2019-06-09`) | Events grouped by source with a consistent color per source. Hide noisy sources (Gmail, Spotify…) with the chips; the choice sticks across days. **citations** shows the file each event cites and whether the line is in the day file or generated from the store (and by which plugin); **markdown** shows the day as it reads, with the generated lines in grey so what the day file holds stands out. Beside the events: the people named and the same date in other years; above them, the monthly summary's note for that day. `←` `→` step through the reading order. |
| **People** (`#/people`) | Every dossier with mention counts, first and last mention, and a per-year sparkline. Mentions are counted by matching the dossier's name, unique first name, nicknames and handles from `meta/aliases.json` against the daily entries. |
| **Person** (`#/p/jane-doe`) | The dossier, mentions per month, related dossiers, and every day that names them with a one-line preview. |
| **Orbit** (`#/orbit`) | Who was around, week by week: the owner at the center and everyone they talked with in the chosen 4 weeks, 3 months or year placed closer the more they talked, colored by the channel they mostly used. Scrub or play through the years; below, the 40 most-talked-to people as lanes of months (click one to move the dial there). Built by `scripts/orbit.js` from the full text of texts, calls, DMs, group chats and replies (a few minutes; `--rescore` re-applies `meta/aliases.json` and `orbit.ignore` in seconds); run it again after adding a source. |
| **Tags** (`#/tags`, `#/tag?t=…`) | In the menu only when Immich is set up. Immich's tags with how many photos carry each, grouped (general, characters, AI, ratings, from/source). A tag's page shows its photos to weed out the tagger's mistakes: tap to select (shift-click for a run), ⤢ to look closer, then take the tag off them all. Removals are written into each photo's `souldox` record, so `immich_enrich.py` never puts them back, and logged to `<index>/tag-removals.jsonl`. Needs `IMMICH_URL` and `IMMICH_API_KEY` in the archive's `.env`, as does the Day page's Photos card. |
| **Sources** (`#/sources`) | Events by source per year or per month (the eight largest sources keep fixed colors everywhere; the rest fold into Other), a table view, and the rollup status of every month and year using the same staleness rules as `scripts/rollup-status.js`. |
| **Upkeep** (`#/upkeep`) | What's waiting on someone: exports due for a fresh copy, exports requested and not yet arrived, open questions and comments, your own reminders, and what the kit fetches by itself with the last run's results. See [Upkeep and the activity log](#upkeep-and-the-activity-log). |
| **Questions** (`#/questions`) | What agents weren't sure of, to answer here or on the page each is about. See [Questions](#questions). |
| **Search** | Two modes, switched on the results page and remembered per browser. *Exact words*: full text across days, summaries, dossiers and docs; several words must all appear; quote a phrase for an exact match; a histogram shows which years the matching days fall in. *By meaning*: the kit's search index (`scripts/build-index.js`), which finds passages that say the same thing in other words, ranks names and rare words too, and with `--messages` covers the full text of conversations and posts; filter by kind and date range; each passage links to its day, summary, dossier or doc. The index and model load on the first search (a few seconds, about 500 MB of memory). `/` focuses the search box. |

Back and forward return to where you were on a page; a link opens the next page at its top. The theme button in the header cycles auto (follows the system), dark and light, remembered per browser; `/?theme=dark#/…` sets it from the address.
| **Docs** | `memory/`, `life/`, `meta/` and the README, with cross-links resolved. |

Markdown links in the archive (`people/x.md`, `timeline/daily/…`) are rewritten into app links, and dates and dossier names in any rendered text become links.

## Reaching it from a phone

The server listens on every interface, so on the same LAN use `http://<pc-ip>:7778` (the startup log prints the addresses), and over Tailscale use the PC's tailnet IP or MagicDNS name on port 7778. Windows Firewall may ask the first time; to allow it without the prompt:

```
New-NetFirewallRule -DisplayName "Soul Dox viewer" -Direction Inbound -Protocol TCP -LocalPort 7778 -Action Allow -Profile Private
```

For HTTPS and a stable name on the tailnet only (if port 443 is taken, pick another):

```
tailscale serve --bg --https=8443 http://127.0.0.1:7778
```

Then open `https://<pc-name>.<tailnet>.ts.net:8443`. Requests are only answered for localhost, private-LAN and Tailscale addresses, this machine's hostname, and `*.ts.net`, which blocks DNS-rebinding from random websites. Add other names with `SOULDOX_HOSTS=name1,name2`.

## Installing it as an app

The viewer is a progressive web app: it has a manifest, icons and a service worker, so browsers offer to install it with its own icon and window. Browsers only allow that over HTTPS (or on localhost), so install from the Tailscale address above, not the plain LAN one:

- **Android Chrome:** open the `ts.net` address, then ⋮ → **Install app** (or **Add to Home screen**).
- **iPhone Safari:** Share → **Add to Home Screen**.
- **Desktop Chrome/Edge:** the install icon at the right end of the address bar.

The installed app keeps its sign-in. If the PC is unreachable the shell still opens and shows the error rather than a browser page. To regenerate the icons, run `node tools/make-icons.js`.

## Users and passcodes

The archive is personal. Define users and the app shows a lock screen until a name and passcode are entered; a device then stays signed in for 30 days. Put them in the environment or in `.env` at the data repo's root (which is gitignored):

```
SOULDOX_USERS=alex:something-long,sam:something-else
```

A single `SOULDOX_PASSCODE=…` also works and defines one user called `me`. Without either, anyone who can reach the port can read everything, and reading state is kept under the name `me`. All users see the same archive; the name only drives reading state and comment attribution. To only listen locally (for use behind `tailscale serve`), set `SOULDOX_BIND=127.0.0.1`.

## What you've read, and what changed

The server remembers, per user, which pages were opened and a hash of their content at the time (`ui/data/reads-<user>.json`, gitignored). A page counts as read after about three seconds on screen. Everywhere a page is listed it carries a status:

- **new to you** (blue dot): never opened
- **changed since you read it** (orange triangle): the page differs from when you last opened it, because an ingest or rollup rewrote it. For a day that is the day as it reads, generated lines included, so a re-read export that changes a day's lines marks it changed too
- **read**: unchanged since you opened it

The overview tiles count both, the life grid can be colored by either, year heatmaps have a "Reading status" option, month calendars and the people table carry dots, and **New** (`#/new`) lists every changed page plus everything not yet read, newest first. On first use click **Mark everything as read** there to set a baseline, after which only real changes and new pages are flagged.

**Reading order.** prev/next on day, month and year pages follow one sequence: a month's days, then that month's summary, then the next month, with the year's summary after December. So "next" on the last recorded day of June opens the June summary, and "next" on the December summary opens the year's. The buttons say where they go. **Next unread** (or `n`) jumps to the next page in that order that is new to you or changed since you read it, wrapping around at the end.

**What changed.** On a page marked changed, the chip opens a comparison with the page as you last saw it: added lines green with `+`, removed lines struck through with `−`, long unchanged stretches folded. Each read keeps a copy of the page content under `ui/data/snap/` (one file per content hash, shared by all readers; for a day, the merged day); for reads older than that, the last git commit before the read time stands in (for a day, its file as committed then, which held every line while parsers still wrote into the day files).

## Raw sources

Every event on a day page has a small **raw** button that opens the records behind it: the raw file the event cites, filtered to that day. No line numbers are needed because every export is structured and every record carries its own timestamp, so the viewer reads the cited file and keeps what falls on the date (matching either local or UTC day, since the parsers used both). The record that best matches the event's wording is marked ★. Adapters exist for:

- Twitter archives (tweets and direct messages), Messenger and Instagram threads, Discord exports
- Gmail mbox: indexed once by byte offset per message (a few minutes for a multi-gigabyte file, cached in `ui/data/`), then the day's messages list and open on click with their text decoded
- Google Calendar (including recurring events), YouTube history pages, Spotify streaming history, Google Fit sessions and daily metrics
- ChatGPT, Claude and Grok exports: the day's conversations, click one to read it
- Bluesky repositories (needs the repo's `node_modules`)
- Generic CSV, JSON, HTML, Markdown and folders for everything else, matching rows, objects, lines or files to the day

Citations with masked digits or renamed calendars are resolved back to the real file. The raw folder defaults to `_raw/` beside the archive; `SOULDOX_RAW` points elsewhere (a worktree checkout has no raw folder of its own). Raw sources are the unmasked originals, visible to every signed-in user.

## What the page will and won't run

The archive is mostly other people's words (messages, mail subjects, posts), and markdown lets raw HTML through. The app cleans everything it renders from the archive down to ordinary formatting (no scripts, event handlers, frames, forms or `javascript:` links), and the server sends a content security policy that only lets the app's own script files run. Browsers may still note a blocked inline handler in the console when such text is parsed; nothing ran.

## Comments

Every day, month, year, person and doc page has a comments box for corrections or context. A comment can also be about one thing on the page:

- **A line of a day.** Each line has a quiet **comment** button beside **raw** (it shows when the line is pointed at or reached with the keyboard, and always on a touch screen). The comment sits under its line, with the same controls as any other: mark resolved, reopen, reply. Resolved ones fold away under the line, and a folded source says how many open comments its lines carry.
- **A raw record.** In the drawer that **raw** opens, each record (one message, one photo, one purchase) has the same button, and its comments sit under it. The line's **raw** button then carries the number of open comments on its records.
- **A passage.** Select words in a summary, a dossier, a doc or a day's line and **Comment on this** appears beside them. The words are marked in the text afterwards, with a small flag that leads to the comment; the comment quotes the words, and clicking the quote goes back to them. A passage stays inside one paragraph, bullet or table cell and is at most 300 characters.

Comments are appended to `meta/comments.md` in the archive as plain markdown, so a person or an agent can read them: one `## ` heading per comment naming the time, the reader and the page, a `Status: open` line, and the text. One that points at something has more lines under `Status:`, written so that the thing can be found again after the page changes (`scripts/lib/comments.js` has the details):

```
## 2026-11-21 14:03:11 — jane on [2019-06-09](timeline/daily/2019-06-09.md)
Status: open
Line (messenger): [14:02] **Messenger: Sam Lee** (12 messages)
Record: messenger "inbox/samlee_1/message_1.json:41" · 2019-06-09T18:02:33.000Z · see you at six then

this is the wrong Sam
```

- `Line:` is the line as it read then, with the plugin that generates it in brackets (a line the day file holds has none). It is found again by its text, else by its bold label, which stays when a rollup gives the line a summary or a count changes (when the label comes more than once that day, the line most like it), else, for a line with no label, by how it starts. A line that is no longer on the day leaves the comment in the page's own list, saying so and quoting the line.
- `Record:` is the plugin, the record's id, its time and how its text starts (masked like a day line). Many plugins number their records by position, so a newer export moves the ids: a record is taken by its id only while its time and text still match, and is otherwise looked for by plugin, time and text. One that isn't in the current exports is shown at the top of the drawer with how it began. A record comes with the `Line:` it was opened from. Records from the viewer's own readers (a mailbox, a Twitter folder) have no plugin or id and are known by the time shown and their text; records inside a conversation that was clicked open in the drawer can't be commented on.
- `Quote:` is the words selected. With a `Line:`, they are part of that line.

**Comments** (`#/comments`) in the nav lists them all, filtered by status, each with what it is about and a link that opens the page at that spot: scrolled to the line or the marked words, or with the drawer open on the record (`#/d/2019-06-09?c=<id>`). Readers can resolve, reopen and reply there too.

Agents see open comments where they read: `scripts/source-dump.js <period> --days` prints each one under the day line or the record it is about (and the rest at the top of its day, or of the dump for the period's summary), and `scripts/comments.js` lists them and marks one resolved with a `Reply:` line saying what changed. `CLAUDE.md` in the data repo tells them to.

## Questions

Agents that aren't sure of something while working on the archive (a caption or label that looks wrong from the surrounding context, a name they can't place, a date that doesn't add up) ask with `scripts/ask.js` instead of listing questions at the end of a chat. Each question is tied to a page, and can quote the line it's about, show photos from Immich with their current captions, and offer one-tap answers. They're stored in `meta/questions.md` in the main checkout (also when the agent works in a worktree, so they show up straight away).

**Questions** (`#/questions`) lists them by status (open, answered, resolved, dropped) and batch; answer there, or follow the page link to answer in context. On the page, the questions about it sit at the top, the quoted line is marked with a **?** (click the quote to jump to it), and after answering **Next question →** goes to the next open one on its own page. An answer moves a question to *answered*; the next agent to work on that page applies it (`ask.js --list answered`, then `ask.js --applied <id> "what changed"`), which resolves it.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `SOULDOX_PORT` | `7778` | Port to listen on |
| `SOULDOX_BIND` | every interface (`::`, falling back to `0.0.0.0`) | Interface to bind; `127.0.0.1` for local only |
| `SOULDOX_DATA` | none | The data repo, when the server isn't started from inside it. The archive served is the folder with `soul-dox.config.js` at or above the current one, else this. To view another checkout or worktree, start the server from inside it (or set this to it) |
| `SOULDOX_ROOT` | none | No longer picks the archive: days come from the store, which belongs to the data repo above. If it is set to any other folder the server stops at startup and says so |
| `SOULDOX_RAW` | `_raw/` in the data repo (a worktree uses the main checkout's) | The raw exports, for the raw-source drawer |
| `SOULDOX_USERS` | none | `name:passcode,name:passcode` — require sign-in |
| `SOULDOX_PASSCODE` | none | Single passcode for one user called `me` (ignored when `SOULDOX_USERS` is set) |
| `SOULDOX_HOSTS` | none | Extra hostnames to answer to, comma-separated |

All of these can also go in `.env` at the data repo's root.

## Start at login

`start-souldox.vbs` runs the server with no console window and logs to `souldox.log`. Run `powershell -ExecutionPolicy Bypass -File install-startup.ps1 -Data <path to your data repo>` once to add it to your Startup folder (`-Data` sets `SOULDOX_DATA` for your user).

## Files

- `server.js` — HTTP server, host allowlist, passcode, static files, JSON API, the Immich calls behind the photo and tag pages
- `index.js` — reads and parses the archive, watches for changes, answers queries. Days come from the store, merged; a parsed day is kept until its text can have changed (its day file's size or modified time, the revision of its generated lines), summaries, dossiers and docs by file size and modified time, and each day's name matches until the names change, so a rebuild after one change takes well under a second
- `sources.js` — the raw records behind an event: source plugins first, then the built-in readers
- `meaning.js` — search by meaning, over the kit's search index
- `state.js` — per-user reading state in `data/`, and the activity log; comments go through `../scripts/lib/comments.js` into `meta/comments.md` (the file's syntax, and how a comment's line or record is found again, are there, shared with `source-dump.js` and `comments.js`), and answers to questions through `../scripts/lib/questions.js` into `meta/questions.md`
- `public/` — the single-page app (`app.js`, `style.css`, `index.html`), `theme.js` (sets the theme before the first paint), the service worker, and the vendored `marked` markdown renderer
- `tools/screenshot.js` — a page at any width and theme through headless Chrome, for checking layout; `tools/check-sources.js` — tries the raw view of a sample of events per source
- `tools/check-index.js` — builds the index from the command line and prints what it found (useful after changing the parser)
