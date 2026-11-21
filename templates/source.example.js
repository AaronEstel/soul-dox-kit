// {{NAME}}: a source plugin (the kit's docs/plugins.md). read() turns the export into records, one per thing
// that happened; everything after that (masking identifiers, day lines, source-dump.js, search, the viewer) is
// shared. Try it with:  run-source.js {{ID}} --records   then  --dry   then no flag to keep the records (the day
// lines are generated from them).

const fs = require('fs');
const path = require('path');

const file = (ctx) => path.join(ctx.RAW, '{{ID}}', 'data.json');

module.exports = {
  id: '{{ID}}',
  name: '{{NAME}}',
  describe: 'where to request the export, and: unzip into _raw/{{ID}}/',
  folder: '{{ID}}',                               // under _raw/
  detect: (ctx) => fs.existsSync(file(ctx)),

  // 'thread': records are messages, printed by source-dump.js as conversations (give each a `thread` and `author`)
  // 'posts':  records stand alone (posts, notes, reviews)
  // false:    the day line says it all (plays, purchases, visits)
  dump: false,

  *read(ctx) {
    const ref = { file: ctx.rel(file(ctx)) };
    for (const item of JSON.parse(fs.readFileSync(file(ctx), 'utf8'))) {
      yield {
        id: String(item.id),                      // stable and unique within this source
        kind: 'post',                             // message | post | comment | visit | play | purchase | note | call | …
        time: Date.parse(item.created_at),        // UTC milliseconds (or `day: 'YYYY-MM-DD'` when that's all there is)
        text: item.text,
        // thread: '{{NAME}}: Sam Lee', author: ctx.aliases.name('{{NAME}}', item.from) || item.from,   for messages
        // attachments: [{ path: '/abs/path/photo.jpg', type: 'photo' }], links: ['https://…'], data: { … },
        ref,
      };
    }
  },

  // The day's timeline lines from that day's records. Without lines(), each record becomes a line of its own.
  // Conversations usually get one line per thread per day; activity, one line per kind per day.
  lines(records) {
    return [{ label: '{{NAME}}', text: `${records.length} post${records.length === 1 ? '' : 's'}`, ref: records[0].ref }];
  },
};
