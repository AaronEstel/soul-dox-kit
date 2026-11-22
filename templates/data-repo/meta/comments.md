# Reader comments

Corrections and context left from the web viewer (the kit's `ui/`). One entry per comment: the heading
gives the time, the reader, and the page it was left on; `Status:` is `open` or `resolved`. A comment
about one thing on the page says which, on the lines right under `Status:`:

- `Line: …` a line of a day as it read then (`Line (plugin): …` when a source plugin generates it). Its
  bold label finds it again after its text has changed.
- `Record: plugin "id" · time · how its text starts` one raw record behind that line: a message, a post,
  a purchase. Found again by its id while the time and text still match, else by its time and text.
- `Quote: …` the words selected: a sentence of a summary, a bullet of a dossier, part of a day line.

Agents: the kit's `scripts/source-dump.js <period> --days` prints a period's open comments beside what
they are about, and `scripts/comments.js --list open` lists them (`--page` for one page, such as a
dossier). After applying one, run `comments.js --resolve <id> "what changed and where"`: it sets
`Status: resolved` and adds a `Reply:` line (the same edit made by hand works too). Readers can also
resolve, reopen and reply from the viewer.
