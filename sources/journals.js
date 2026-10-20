// Old journals saved as text (config.journals; lib/old-journals.js splits them into dated entries). The entries are
// in the dump and search, each on its date (they carry no time). They have no timeline lines of their own: rollups
// write about them from the dump, and the documents source cites the files they came from.

const { loadJournals } = require('../scripts/lib/old-journals');

module.exports = {
  id: 'journals',
  name: 'Old journals',
  describe: 'journal files extracted to text under _raw/, described in config.journals',
  folder: (ctx) => [(ctx.config.journals || {}).dir, (ctx.config.journals || {}).src],
  detect: (ctx) => Boolean((ctx.config.journals || {}).dir),
  dump: 'posts',

  *read(ctx) {
    for (const [i, j] of loadJournals(ctx.RAW).entries()) {
      yield { id: `${i}`, kind: 'journal', day: j.date, time: Date.parse(`${j.date}T12:00:00-05:00`), thread: `${j.title} (date only; ${j.source})`, text: `\n${j.text}`, ref: { file: j.source } };
    }
  },

  lines: () => [],
};
