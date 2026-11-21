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
//        node scripts/run-source.js <id> --keep | --accept       after a read was refused (below)
//        node scripts/run-source.js <id> --forget <record id>… | --forget-all   drop kept records
//
// A line is new when no day read with it before: not generated from the last read of the export, and not standing
// in a day file under its label. A line someone gave a summary in the day file is neither new nor changed.
//
// An export that comes back with less than it had loses nothing: the records the last read had and this one lacks
// are kept in _raw/kept/<id>.jsonl and go on making their lines (lib/store.js). The run says how many. A read that
// lacks more than half of the last one is refused instead and changes nothing (the export was probably moved, or
// an edit changed the ids): --keep takes it and keeps everything missing, --accept takes it as it is and lets the
// missing records and their lines go. --forget removes kept records that shouldn't stay, by the ids they have in
// the kept file. A plugin with keep: false (a photo library, a calendar) keeps nothing: what leaves it is gone.

const fs = require('fs');
const path = require('path');
const { findPlugins, missingFlags, context, readRecords } = require('./lib/plugins');
const { DATA, KIT } = require('./lib/paths');

// mode: 'keep' | 'accept' | null; forget: a Set of kept record ids, or true for all
function run(id, { dry = false, check = false, records = false, mode = null, forget = null } = {}) {
  const plugins = findPlugins();
  const p = plugins.get(id);
  if (!p) throw new Error(`no plugin "${id}" (have: ${[...plugins.keys()].join(', ')})`);
  // a plugin that needs Node flags (node:sqlite wants --experimental-sqlite before Node 22.13) runs in a process that has them
  const flags = missingFlags([p]);
  if (flags.length) {
    const more = [...(dry ? ['--dry'] : []), ...(check ? ['--check'] : []), ...(records ? ['--records'] : []), ...(mode ? [`--${mode}`] : []), ...(forget === true ? ['--forget-all'] : forget ? ['--forget', ...forget] : [])];
    const r = require('child_process').spawnSync(process.execPath, [...process.execArgv, ...flags, __filename, id, ...more], { stdio: 'inherit' });
    if (r.status) process.exitCode = r.status;
    return null;
  }
  const ctx = context();
  if (p.detect && !p.detect(ctx)) { console.log(`${p.name || id}: no export found in _raw/ (${p.describe || 'see the plugin'})`); return null; }
  const t0 = Date.now();
  if (records) { for (const r of readRecords(p, ctx)) console.log(JSON.stringify(r)); return null; }
  const store = require('./lib/store');
  const days = require('./lib/days');
  const real = !dry && !check;
  store.syncDays({ records: false });   // the days as they read before this run, whatever the exports hold now
  // The export is read here every time. A real run stores the records (with the kept ones the read lacks) and
  // makes the lines from the stored ones; --dry and --check make them from the records as they would be stored,
  // and store nothing.
  let rs, changes, made, kept = 0, inUse = 0;
  if (real) {
    let r;
    try { r = store.refresh(p, ctx, () => readRecords(p, ctx), { mode, forget }); } catch (e) {
      if (!e.refused) throw e;
      console.log(e.message);
      process.exitCode = 1;
      return { refused: true, added: [], changed: [], gone: [], kept: 0 };
    }
    rs = r.records; kept = r.kept; inUse = r.inUse;
    if (r.note) console.log(r.note);
    days.generate(p, ctx, { force: true });
    changes = [];
    store.syncDays({ again: true, records: false, report: (c) => changes.push(c) });
    made = store.all('SELECT coalesce(sum(n), 0) AS lines, count(*) AS days FROM gen_days WHERE plugin = ? AND n > 0', p.id)[0];
  } else {
    rs = readRecords(p, ctx);
    const s = store.settle(p, rs, { mode, forget, write: false });
    if (s.refused) {
      console.log(`(would be refused) ${store.refusedNote(p, s.refused)}`);
      process.exitCode = 1;
      return { refused: true, added: [], changed: [], gone: [], kept: 0 };
    }
    kept = s.kept; inUse = s.inUse;
    if (kept) console.log(`(would be kept) ${store.keptNote(p, kept)}`);
    const fresh = days.renderDays(p, ctx, store.asStored(p.id, s.records));
    changes = days.preview(p, fresh);
    made = { lines: [...fresh.values()].reduce((n, xs) => n + xs.length, 0), days: fresh.size };
  }
  // a line that went and one that came under the same label on the same day: the line changed (a count went up)
  const res = { added: [], changed: [], gone: [], kept };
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
  const extra = p.finish && real ? p.finish(rs, ctx) : null;
  if (extra) console.log(`${p.name || id}: ${extra}`);
  if (dry) for (const l of [...res.added, ...res.changed.map((x) => `${x} (changed)`)]) console.log(l.slice(0, 240));
  if (check && res.added.length) { console.log('not yet in the timeline:'); for (const l of res.added.slice(0, 20)) console.log(`  ${l.slice(0, 200)}`); }
  // Lines the days had that are no longer made: records taken as they are (--accept, --forget, a plugin with
  // keep: false), or lines that changed with the code or the settings.
  if (res.gone.length) { console.log(`${real ? 'no longer' : 'would no longer be'} in the timeline:`); for (const l of res.gone.slice(0, 20)) console.log(`  ${l.slice(0, 200)}`); if (res.gone.length > 20) console.log(`  … and ${res.gone.length - 20} more`); }
  const will = real ? '' : 'would be ';
  console.log(`${p.name || id}: ${rs.length} records${inUse ? ` and ${inUse} kept from earlier reads` : ''} → ${made.lines} lines over ${made.days} days; ${res.added.length} ${will}new${res.changed.length ? `, ${res.changed.length} ${will}changed` : ''}${res.gone.length ? `, ${res.gone.length} ${will}gone` : ''} in ${Date.now() - t0} ms`);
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
  const mode = args.includes('--keep') ? 'keep' : args.includes('--accept') ? 'accept' : null;
  // --forget takes the kept records' ids that follow it (the plugin's id comes first, before the flag)
  const after = args.indexOf('--forget');
  const forget = args.includes('--forget-all') ? true : after >= 0 ? new Set(args.slice(after + 1).filter((a) => !a.startsWith('--'))) : null;
  if (args.includes('--new')) {
    try { scaffold(id); } catch (e) { console.error(e.message); process.exitCode = 1; }
  } else if (args.includes('--all')) {
    // each in turn; one that fails is reported and the rest still run
    const ctx = context();
    const failed = [], refused = [];
    const sum = { sources: 0, added: 0, changed: 0, gone: 0, kept: 0 };
    for (const p of findPlugins().values()) {
      if (p.detect && !p.detect(ctx)) continue;
      try {
        const res = run(p.id, { dry: args.includes('--dry'), check: args.includes('--check') });
        if (process.exitCode) { failed.push(p.id); process.exitCode = 0; }
        if (res && res.refused) refused.push(p.id);
        else if (res) { sum.sources++; sum.added += res.added.length; sum.changed += res.changed.length; sum.gone += res.gone.length; sum.kept += res.kept; }
      } catch (e) { failed.push(p.id); console.error(`${p.name || p.id}: ${e.message}`); }
    }
    // the last line is what a scheduled run reports (upkeep.js)
    const will = args.includes('--dry') || args.includes('--check') ? 'would be ' : '';
    console.log(`All ${sum.sources} sources: ${sum.added} day lines ${will}new, ${sum.changed} ${will}changed, ${sum.gone} ${will}gone${sum.kept ? `; ${sum.kept} records missing from an export ${will}kept (_raw/kept/)` : ''}`);
    if (failed.length) {
      console.error(`failed: ${failed.join(', ')}${refused.length ? ` (${refused.join(', ')}: the read lacked more than half of the last one and was not taken; run-source.js <id> --keep or --accept)` : ''}`);
      process.exitCode = 1;
    }
  } else if (!id) {
    const ctx = context();
    for (const p of findPlugins().values()) console.log(`${p.id.padEnd(18)} ${p.detect && !p.detect(ctx) ? 'no export   ' : 'export found'}  ${p.describe || ''}`);
  } else {
    run(id, { dry: args.includes('--dry'), check: args.includes('--check'), records: args.includes('--records'), mode, forget });
  }
}

module.exports = { run };
