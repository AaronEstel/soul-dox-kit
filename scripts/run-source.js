#!/usr/bin/env node
// Runs a source plugin (sources/*.js in the kit or the data repo; see docs/plugins.md): reads its records and adds
// the daily timeline lines that aren't there yet, masked and with former names replaced.
//
// Usage: node scripts/run-source.js                  list the plugins and whether their exports are in _raw/
//        node scripts/run-source.js <id> [--dry]      add the lines (--dry: print them instead)
//        node scripts/run-source.js --all [--dry]     every plugin whose export is there, one after another
//        node scripts/run-source.js --new <id>        start a plugin of your own: sources/<id>.js in the data repo
//        node scripts/run-source.js <id> --check      how many of its lines are already in the timeline
//        node scripts/run-source.js <id> --records    print its records as JSON lines

const fs = require('fs');
const path = require('path');
const { findPlugins, missingFlags, context, readRecords, render, write } = require('./lib/plugins');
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
  const rs = readRecords(p, ctx);
  if (records) { for (const r of rs) console.log(JSON.stringify(r)); return null; }
  const byDay = render(p, rs, ctx);
  const res = write(byDay, { dry: dry || check, present: p.present });
  const lines = [...byDay.values()].reduce((n, xs) => n + xs.length, 0);
  // anything else the plugin keeps besides day lines (Keep's long notes as memory documents)
  const extra = p.finish && !dry && !check ? p.finish(rs, ctx) : null;
  if (extra) console.log(`${p.name || id}: ${extra}`);
  if (dry) for (const l of res.fresh) console.log(l.slice(0, 240));
  if (check && res.added) { console.log('not yet in the timeline:'); for (const l of res.fresh.slice(0, 20)) console.log(`  ${l.slice(0, 200)}`); }
  console.log(`${p.name || id}: ${rs.length} records → ${lines} lines over ${byDay.size} days; ${res.present} already there, ${res.added} ${dry || check ? 'would be ' : ''}added${res.replaced ? `, ${res.replaced} ${dry || check ? 'would be ' : ''}replaced` : ''} (${res.created} new day files) in ${Date.now() - t0} ms`);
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
    for (const p of findPlugins().values()) {
      if (p.detect && !p.detect(ctx)) continue;
      try { run(p.id, { dry: args.includes('--dry'), check: args.includes('--check') }); if (process.exitCode) { failed.push(p.id); process.exitCode = 0; } }
      catch (e) { failed.push(p.id); console.error(`${p.name || p.id}: ${e.message}`); }
    }
    if (failed.length) { console.error(`failed: ${failed.join(', ')}`); process.exitCode = 1; }
  } else if (!id) {
    const ctx = context();
    for (const p of findPlugins().values()) console.log(`${p.id.padEnd(18)} ${p.detect && !p.detect(ctx) ? 'no export   ' : 'export found'}  ${p.describe || ''}`);
  } else {
    run(id, { dry: args.includes('--dry'), check: args.includes('--check'), records: args.includes('--records') });
  }
}

module.exports = { run };
