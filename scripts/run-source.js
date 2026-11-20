#!/usr/bin/env node
// Runs a source plugin (sources/*.js in the kit or the data repo; see docs/plugins.md): reads its export and keeps
// the records in the archive's store, from which its day lines are generated whenever a day is read (lib/days.js).
// It writes no day file: those hold only what someone wrote or changed.
//
// Usage: node scripts/run-source.js                  list the plugins and whether their exports are in _raw/
//        node scripts/run-source.js <id>              read the export; says which day lines are new, changed or gone
//        node scripts/run-source.js <id> --dry        print those lines and keep nothing
//        node scripts/run-source.js <id> --check      only count them, and keep nothing
//        node scripts/run-source.js --all [--dry|--check]   every plugin whose export is there, one after another
//        node scripts/run-source.js --new <id>        start a plugin of your own: sources/<id>.js in the data repo
//        node scripts/run-source.js <id> --records    print its records as JSON lines
//
// A line is new when no day read with it before: not generated from the last read of the export, and not standing
// in a day file under its label. A line someone gave a summary in the day file is neither new nor changed.

const fs = require('fs');
const path = require('path');
const { findPlugins, missingFlags, context, readRecords } = require('./lib/plugins');
const { DATA, KIT } = require('./lib/paths');

function run(id, { dry = false, check = false, records = false } = {}) {
  const plugins = findPlugins();
  const p = plugins.get(id);
  if (!p) throw new Error(`no plugin "${id}" (have: ${[...plugins.keys()].join(', ')})`);
  // a plugin that needs Node flags (node:sqlite wants --experimental-sqlite before Node 22.13) runs in a process that has them
  const flags = missingFlags([p]);
  if (flags.length) {
    const r = require('child_process').spawnSync(process.execPath, [...process.execArgv, ...flags, __filename, id, ...(dry ? ['--dry'] : []), ...(check ? ['--check'] : []), ...(records ? ['--records'] : [])], { stdio: 'inherit' });
    if (r.status) process.exitCode = r.status;
    return null;
  }
  const ctx = context();
  if (p.detect && !p.detect(ctx)) { console.log(`${p.name || id}: no export found in _raw/ (${p.describe || 'see the plugin'})`); return null; }
  const t0 = Date.now();
  if (records) { for (const r of readRecords(p, ctx)) console.log(JSON.stringify(r)); return null; }
  const store = require('./lib/store');
  const days = require('./lib/days');
  const keep = !dry && !check;
  store.syncDays({ records: false });   // the days as they read before this run, whatever the exports hold now
  // The export is read here every time. A real run keeps the records and makes the lines from the kept ones;
  // --dry and --check make them from the records as they would be kept, and keep nothing.
  let rs, changes, made;
  if (keep) {
    rs = store.refresh(p, ctx, () => readRecords(p, ctx));
    days.generate(p, ctx, { force: true });
    changes = [];
    store.syncDays({ again: true, records: false, report: (c) => changes.push(c) });
    made = store.all('SELECT coalesce(sum(n), 0) AS lines, count(*) AS days FROM gen_days WHERE plugin = ? AND n > 0', p.id)[0];
  } else {
    rs = readRecords(p, ctx);
    const fresh = days.renderDays(p, ctx, store.asStored(p.id, rs));
    changes = days.preview(p, fresh);
    made = { lines: [...fresh.values()].reduce((n, xs) => n + xs.length, 0), days: fresh.size };
  }
  // a line that went and one that came under the same label on the same day: the line changed (a count went up)
  const res = { added: [], changed: [], gone: [] };
  const label = (l) => (l.match(/\*\*[^*]+\*\*/) || [l])[0];
  for (const c of changes) {
    const d = days.lineDiff(c.before, c.after);
    for (const l of d.added) {
      const i = d.gone.findIndex((g) => label(g) === label(l));
      if (i < 0) res.added.push(`${c.day} ${l}`); else { d.gone.splice(i, 1); res.changed.push(`${c.day} ${l}`); }
    }
    for (const l of d.gone) res.gone.push(`${c.day} ${l}`);
  }
  // anything else the plugin keeps besides day lines (Keep's long notes as memory documents)
  const extra = p.finish && keep ? p.finish(rs, ctx) : null;
  if (extra) console.log(`${p.name || id}: ${extra}`);
  if (dry) for (const l of [...res.added, ...res.changed.map((x) => `${x} (changed)`)]) console.log(l.slice(0, 240));
  if (check && res.added.length) { console.log('not yet in the timeline:'); for (const l of res.added.slice(0, 20)) console.log(`  ${l.slice(0, 200)}`); }
  // Lines the days had that the export no longer gives: worth a look, since a day file no longer keeps a copy.
  // (An export that only covers recent months must be kept beside the older ones in _raw/, not in their place.)
  if (res.gone.length) { console.log(`${keep ? 'no longer' : 'would no longer be'} in the timeline:`); for (const l of res.gone.slice(0, 20)) console.log(`  ${l.slice(0, 200)}`); if (res.gone.length > 20) console.log(`  … and ${res.gone.length - 20} more`); }
  const will = keep ? '' : 'would be ';
  console.log(`${p.name || id}: ${rs.length} records → ${made.lines} lines over ${made.days} days; ${res.added.length} ${will}new${res.changed.length ? `, ${res.changed.length} ${will}changed` : ''}${res.gone.length ? `, ${res.gone.length} ${will}gone` : ''} in ${Date.now() - t0} ms`);
  return res;
}

// A plugin to fill in, in the data repo's sources/ (move it to the kit's when it's worth sharing)
function scaffold(id) {
  if (!/^[a-z][a-z0-9-]*$/.test(id || '')) throw new Error('give the new plugin a short lowercase id: run-source.js --new my-source');
  if (findPlugins().has(id)) throw new Error(`there is already a plugin "${id}" (${findPlugins().get(id).file})`);
  const file = path.join(DATA, 'sources', `${id}.js`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const name = id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  fs.writeFileSync(file, fs.readFileSync(path.join(KIT, 'templates', 'source.example.js'), 'utf8').split('{{ID}}').join(id).split('{{NAME}}').join(name));
  const near = path.relative(process.cwd(), __filename);
  const me = (near.startsWith(path.join('..', '..', '..')) ? __filename : near).split(path.sep).join('/');
  console.log(`Wrote ${file}. Put the export under _raw/${id}/, fill in read(), then:
  node ${me} ${id} --records   its records as JSON lines
  node ${me} ${id} --dry       the day lines it would add
See ${path.join(KIT, 'docs', 'plugins.md')}.`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const id = args.find((a) => !a.startsWith('--'));
  if (args.includes('--new')) {
    try { scaffold(id); } catch (e) { console.error(e.message); process.exitCode = 1; }
  } else if (args.includes('--all')) {
    // each in turn; one that fails is reported and the rest still run
    const ctx = context();
    const failed = [];
    const sum = { sources: 0, added: 0, changed: 0, gone: 0 };
    for (const p of findPlugins().values()) {
      if (p.detect && !p.detect(ctx)) continue;
      try {
        const res = run(p.id, { dry: args.includes('--dry'), check: args.includes('--check') });
        if (process.exitCode) { failed.push(p.id); process.exitCode = 0; }
        if (res) { sum.sources++; sum.added += res.added.length; sum.changed += res.changed.length; sum.gone += res.gone.length; }
      } catch (e) { failed.push(p.id); console.error(`${p.name || p.id}: ${e.message}`); }
    }
    // the last line is what a scheduled run reports (upkeep.js): lines that went away are worth seeing there
    const will = args.includes('--dry') || args.includes('--check') ? 'would be ' : '';
    console.log(`All ${sum.sources} sources: ${sum.added} day lines ${will}new, ${sum.changed} ${will}changed, ${sum.gone} ${will}gone${sum.gone ? ' (listed above: nothing else keeps a copy of a generated line)' : ''}`);
    if (failed.length) { console.error(`failed: ${failed.join(', ')}`); process.exitCode = 1; }
  } else if (!id) {
    const ctx = context();
    for (const p of findPlugins().values()) console.log(`${p.id.padEnd(18)} ${p.detect && !p.detect(ctx) ? 'no export   ' : 'export found'}  ${p.describe || ''}`);
  } else {
    run(id, { dry: args.includes('--dry'), check: args.includes('--check'), records: args.includes('--records') });
  }
}

module.exports = { run };
