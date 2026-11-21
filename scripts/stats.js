#!/usr/bin/env node
// Counts from the archive's store (lib/store.js): who talked how much and when, what each source holds, what the
// days are made of. For questions that are about amounts, a few lines here stand in for reading a month of
// messages. Read-only.
//
// Usage:
//   node scripts/stats.js threads 2019-06 [--only=messenger,texts] [--top 40]
//        the period's conversations, busiest first: messages, days, and who said how many
//   node scripts/stats.js person "Jane Doe" [--by month] [--from 2016 --to 2019-06]
//        messages exchanged with someone, by year (or month) and source: all of a one-to-one conversation,
//        and only their own messages in a group
//   node scripts/stats.js sources [2019]           records per source by year (or by month of that year)
//   node scripts/stats.js labels 2019-06           the period's day lines by label (generated ones and the day files')
//   node scripts/stats.js sql "SELECT …"           one SELECT of your own (tables: records, lines, cites, days, gen;
//                                                  lines.origin is the plugin a generated line came from, NULL for
//                                                  one the day file holds)
//
// A period is YYYY, YYYY-MM or YYYY-MM-DD, by the owner's local day. The first run reads every export into
// the store (a few minutes); after that only what changed.

const store = require('./lib/store');
const { findPlugins, context, savedRecords } = require('./lib/plugins');

const args = process.argv.slice(2);
const [cmd, ...rest] = args;
const words = rest.filter((a, i) => !a.startsWith('--') && !['--by', '--from', '--to', '--top'].includes(rest[i - 1]));
const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
const only = (rest.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const num = (n) => Number(n).toLocaleString('en-US');
const span = (p) => (/^\d{4}(-\d{2}){0,2}$/.test(p || '') ? [p, `${p}￿`] : null);
const fail = (msg) => { console.error(msg); process.exit(1); };

// every source with an export, read into the store if it isn't there or has changed
function fill() {
  const ctx = context();
  for (const p of findPlugins().values()) {
    if (p.detect && !p.detect(ctx)) continue;
    try { savedRecords(p, ctx, { from: 0, to: 0 }); } catch (e) { console.error(`${p.name || p.id}: ${e.message}`); }
  }
}
const pluginFilter = () => (only.length ? `AND plugin IN (${only.map(() => '?').join(',')})` : '');

// Who said how much, per conversation, author and day, straight from the store's index. Texts are filed as
// "Text to Jane" and "Text from Jane" with no author: here they are one conversation, "Texts: Jane", with the owner
// and Jane as its two voices. Records with no one speaking (photos, documents) aren't conversations.
function talk(from, to) {
  const owner = require('./lib/config').owner.name;
  const rows = store.all(`SELECT plugin, thread, author, day, count(*) AS n FROM records
    WHERE day >= ? AND day < ? AND thread IS NOT NULL AND shadowed = 0 ${pluginFilter()} GROUP BY plugin, thread, author, day`, from, to, ...only);
  const out = [];
  for (const r of rows) {
    const m = r.author ? null : r.thread.match(/^Text (to|from) (.+)$/);
    if (m) out.push({ ...r, thread: `Texts: ${m[2]}`, author: m[1] === 'to' ? owner : m[2] });
    else if (r.author) out.push(r);
  }
  return out;
}
const keyOf = (r) => `${r.plugin}\u0001${r.thread}`;

function threads() {
  const range = span(words[0]) || fail('Usage: stats.js threads YYYY[-MM[-DD]] [--only=a,b] [--top 40]');
  fill();
  const top = Math.max(1, Number(opt('--top')) || 40);
  const by = new Map();
  for (const r of talk(...range)) {
    const t = by.get(keyOf(r)) || by.set(keyOf(r), { plugin: r.plugin, thread: r.thread, n: 0, days: new Set(), who: new Map() }).get(keyOf(r));
    t.n += r.n; t.days.add(r.day); t.who.set(r.author, (t.who.get(r.author) || 0) + r.n);
  }
  const rows = [...by.values()].sort((x, y) => y.n - x.n);
  console.log(`${words[0]}: ${num(rows.reduce((sum, r) => sum + r.n, 0))} messages in ${num(rows.length)} conversations`);
  for (const r of rows.slice(0, top)) {
    const days = [...r.days].sort(), who = [...r.who].sort((x, y) => y[1] - x[1]);
    const names = who.slice(0, 5).map(([w, n]) => `${w} ${num(n)}`).join(', ') + (who.length > 5 ? `, ${who.length - 5} more` : '');
    console.log(`${num(r.n).padStart(7)}  ${r.thread}  [${r.plugin}; ${days.length} day${days.length === 1 ? '' : 's'}, ${days[0] === days.at(-1) ? days[0] : `${days[0]} to ${days.at(-1)}`}]  ${names}`);
  }
  if (rows.length > top) console.log(`… ${rows.length - top} more conversations (--top ${rows.length} for all)`);
}

// A person's names, lowercased: the one given, and when meta/aliases.json knows them by it, their canonical name
// and every alias
function otherNames(name) {
  const low = name.toLowerCase(), out = new Set([low]);
  try {
    const { DATA } = require('./lib/paths');
    for (const e of Object.values(JSON.parse(require('fs').readFileSync(require('path').join(DATA, 'meta', 'aliases.json'), 'utf8')))) {
      const all = [e.canonical, ...(e.aliases || []).map((a) => a.name)].filter(Boolean).map((n) => String(n).toLowerCase());
      if (all.includes(low)) for (const n of all) out.add(n);
    }
  } catch { /* no aliases */ }
  return out;
}

function person() {
  const name = words[0] || fail('Usage: stats.js person "Name" [--by month] [--from YYYY[-MM]] [--to YYYY[-MM]]');
  fill();
  const len = opt('--by') === 'month' ? 7 : 4;
  // every name meta/aliases.json has for them: the sources print people under different ones
  const names = otherNames(name);
  const isThem = (a) => names.has(String(a || '').toLowerCase());
  const titled = [...names].filter((n) => n === name.toLowerCase() || n.includes(' '));   // a bare handle inside a title could be anyone
  const rows = talk('0000', '9999');
  // the conversations they're in: ones they spoke in, and ones named for them. One with two voices is one-to-one.
  const voices = new Map(), theirs = new Set();
  for (const r of rows) {
    (voices.get(keyOf(r)) || voices.set(keyOf(r), new Set()).get(keyOf(r))).add(r.author);
    if (isThem(r.author) || titled.some((n) => r.thread.toLowerCase().includes(n))) theirs.add(keyOf(r));
  }
  if (!theirs.size) return console.log(`No conversations with "${name}" in the store. Names are as the sources print them; try part of the name, or: stats.js sql "SELECT DISTINCT author FROM records WHERE author LIKE '%…%'"`);
  const direct = new Set([...theirs].filter((k) => voices.get(k).size <= 2));
  const from = opt('--from') || '0000', to = `${opt('--to') || '9999'}\uffff`;
  const table = new Map();   // period -> plugin -> { all, theirs }
  for (const r of rows) {
    if (!theirs.has(keyOf(r)) || r.day < from || r.day >= to) continue;
    if (!direct.has(keyOf(r)) && !isThem(r.author)) continue;   // in a group, only what they said themselves
    const p = table.get(r.day.slice(0, len)) || table.set(r.day.slice(0, len), new Map()).get(r.day.slice(0, len));
    const c = p.get(r.plugin) || p.set(r.plugin, { all: 0, theirs: 0 }).get(r.plugin);
    c.all += r.n;
    if (isThem(r.author)) c.theirs += r.n;
  }
  if (names.size > 1) console.log(`also counted as: ${[...names].filter((n) => n !== name.toLowerCase()).join(', ')}`);
  console.log(`${name}: ${theirs.size} conversation${theirs.size === 1 ? '' : 's'} (${direct.size} one-to-one). Messages by ${len === 7 ? 'month' : 'year'}, with their own in parentheses:`);
  let total = 0;
  for (const period of [...table.keys()].sort()) {
    const cells = [...table.get(period)].sort((x, y) => y[1].all - x[1].all);
    total += cells.reduce((sum, [, c]) => sum + c.all, 0);
    console.log(`${period}  ${cells.map(([plugin, c]) => `${plugin} ${num(c.all)} (${num(c.theirs)})`).join(' · ')}`);
  }
  console.log(`total ${num(total)}`);
}

function sources() {
  fill();
  const year = words[0];
  if (year && !/^\d{4}$/.test(year)) fail('Usage: stats.js sources [YYYY]');
  const len = year ? 7 : 4;
  const rows = year
    ? store.all('SELECT plugin, substr(day, 1, 7) AS period, count(*) AS n FROM records WHERE day >= ? AND day < ? GROUP BY plugin, period', year, `${year}￿`)
    : store.all('SELECT plugin, substr(day, 1, 4) AS period, count(*) AS n FROM records GROUP BY plugin, period');
  const periods = [...new Set(rows.map((r) => r.period))].sort(), plugins = new Map();
  for (const r of rows) (plugins.get(r.plugin) || plugins.set(r.plugin, {}).get(r.plugin))[r.period] = r.n;
  const width = Math.max(len, 7);
  console.log(`${'source'.padEnd(18)} ${periods.map((p) => (year ? p.slice(5) : p).padStart(width)).join(' ')} ${'total'.padStart(9)}`);
  for (const [plugin, by] of [...plugins].sort((a, b) => Object.values(b[1]).reduce((s, n) => s + n, 0) - Object.values(a[1]).reduce((s, n) => s + n, 0))) {
    console.log(`${plugin.padEnd(18)} ${periods.map((p) => (by[p] ? num(by[p]) : '·').padStart(width)).join(' ')} ${num(Object.values(by).reduce((s, n) => s + n, 0)).padStart(9)}`);
  }
}

function labels() {
  const range = span(words[0]) || fail('Usage: stats.js labels YYYY[-MM[-DD]]');
  store.syncDays();
  const rows = store.all("SELECT coalesce(label, '(no label)') AS label, count(*) AS n, count(DISTINCT day) AS days FROM lines WHERE day >= ? AND day < ? GROUP BY label ORDER BY n DESC", ...range);
  // "Messenger: Jane Doe" and "Messenger: Sam Lee" are one kind of line
  const kinds = new Map();
  for (const r of rows) { const k = r.label.replace(/[:(].*$/, '').replace(/\s+@\S+/, '').trim() || r.label; const c = kinds.get(k) || kinds.set(k, { n: 0, labels: 0 }).get(k); c.n += r.n; c.labels++; }
  console.log(`${words[0]}: ${num(rows.reduce((s, r) => s + r.n, 0))} day lines`);
  for (const [k, c] of [...kinds].sort((a, b) => b[1].n - a[1].n)) console.log(`${num(c.n).padStart(7)}  ${k}${c.labels > 1 ? `  (${c.labels} different labels)` : ''}`);
}

function sql() {
  const q = words[0] || fail('Usage: stats.js sql "SELECT …"   (tables: records, lines, cites, days, plugins)');
  if (/\brecords\b/i.test(q)) fill();
  if (/\b(lines|cites|days)\b/i.test(q)) store.syncDays();
  let rows;
  try { rows = store.all(q); } catch (e) { fail(e.message); }
  if (!rows.length) return console.log('(no rows)');
  const cap = rest.includes('--all') ? rows.length : 200;
  console.log(Object.keys(rows[0]).join('\t'));
  for (const r of rows.slice(0, cap)) console.log(Object.values(r).map((v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').slice(0, 300))).join('\t'));
  if (rows.length > cap) console.log(`… ${rows.length - cap} more rows (--all)`);
}

const commands = { threads, person, sources, labels, sql };
if (!commands[cmd]) fail('Usage: node scripts/stats.js threads|person|sources|labels|sql …   (see the top of the file)');
commands[cmd]();
