# Source plugins

A source plugin teaches the kit to read one kind of export. It turns the export into **records**, one per thing
that happened, and everything after that is shared: masking identifiers, replacing former names, resolving
people through `meta/aliases.json`, writing the daily timeline lines, `source-dump.js` (what rollups read), and the
search index. A plugin is the only code a new source needs.

Plugins live in `sources/` in the kit, or in `sources/` in your own data repo, for sources only you care about. A
plugin in your data repo with the same `id` as one in the kit replaces it.

Run one with `node <kit>/scripts/run-source.js <id>`; `run-source.js` with no arguments lists the plugins and
whether their exports are in `_raw/`. See `sources/telegram.js` (a messenger) and `sources/steam.js` (activity
rolled up per day) for complete examples.

## The plugin

```js
// sources/example.js
module.exports = {
  id: 'example',                       // short, lowercase; also the --only name in source-dump.js
  name: 'Example',
  describe: 'Settings → Privacy → Download your data; unzip into _raw/example/',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'example', 'data.json')),

  // Every record in the export. An array or a generator; synchronous.
  *read(ctx) { /* yield records */ },

  // Optional. The day's timeline lines from that day's records (see "Lines"). Without it, each record
  // becomes a line of its own.
  lines(records, ctx) { return [/* { label, text, ref } */]; },

  dedupe: 'label',                     // how a line already in a day file is recognized: 'label' or 'line'
  dump: 'thread',                      // source-dump.js: 'thread' prints records as conversations; false skips
};
```

`ctx` holds `RAW` and `DATA` (absolute paths), `config` (the data repo's `soul-dox.config.js` over the kit's
defaults), `rel(absPath)` (a path as `_raw/...`, for citing), and `aliases.name(platform, handle)`, the canonical
name for a handle or `null`.

## Records

```js
{
  id: 'chat-42:1871',          // required: stable and unique within the source (the export's own ids are best)
  kind: 'message',             // required: message | post | comment | visit | play | purchase | note | call | ...
  time: 1716289084000,         // UTC milliseconds; or, when only the date is known:
  day: '2024-05-21',           //   the date instead of time
  thread: 'Example: Sam Lee',  // the conversation, for messages
  author: 'Sam Lee',           // who wrote it (already resolved to a name where possible)
  people: ['Sam Lee'],         // who else took part
  text: 'see you at 7',        // what it said, as plain text
  attachments: [{ path: '/abs/path/voice.ogg', type: 'audio' }],
  links: ['https://example.com/a'],
  data: { },                   // anything else the plugin's lines() needs
  ref: { file: '_raw/example/data.json', locator: 'chat 42, message 1871' },   // required: where it came from
}
```

Write records as the export has them. Don't mask or redact them yourself: the runner masks identifiers
(`lib/pii.js`) and former names (`redact-deadname.js`) in every line it writes, so a plugin can't forget.

## Lines

The timeline has one Markdown line per thing worth a glance:

```
- **Telegram: Sam Lee**: 7 messages — *Source: _raw/telegram/result.json*
```

`lines(records)` gets one day's records (days are UTC) and returns `{ label, text, ref, time? }` objects: the bold
label, what follows it, the source to cite, and an optional time shown as `[HH:MM]`. Conversations usually get one
line per thread per day; activity (searches, achievements, plays) usually gets one line per kind per day.

**Keep labels stable.** Rollups add a summary after a line's label, and later runs recognize the line by its label
(`dedupe: 'label'`) or by its whole text (`dedupe: 'line'`, for sources with several same-labeled lines a day).
Changing a label's wording after a source has been written makes duplicates.

## Checking a plugin

`node <kit>/scripts/run-source.js <id> --check` renders every line and reports how many are already in the
timeline; `--dry` prints the lines that would be added; `--records` prints the records as JSON lines.
