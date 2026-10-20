#!/usr/bin/env node
// Runs a source plugin (sources/*.js in the kit or the data repo; see docs/plugins.md): reads its records and adds
// the daily timeline lines that aren't there yet, masked and with former names replaced.
//
// Usage: node scripts/run-source.js                  list the plugins and whether their exports are in _raw/
//        node scripts/run-source.js <id> [--dry]      add the lines (--dry: print them instead)
//        node scripts/run-source.js <id> --check      how many of its lines are already in the timeline
//        node scripts/run-source.js <id> --records    print its records as JSON lines

const { findPlugins, context, readRecords, render, write } = require('./lib/plugins');

function run(id, { dry = false, check = false, records = false } = {}) {
  const plugins = findPlugins();
  const p = plugins.get(id);
  if (!p) throw new Error(`no plugin "${id}" (have: ${[...plugins.keys()].join(', ')})`);
  // a plugin that needs Node flags (node:sqlite wants --experimental-sqlite in Node 22) runs in a process that has them
  const flags = (p.node || []).filter((f) => !process.execArgv.includes(f));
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

if (require.main === module) {
  const args = process.argv.slice(2);
  const id = args.find((a) => !a.startsWith('--'));
  if (!id) {
    const ctx = context();
    for (const p of findPlugins().values()) console.log(`${p.id.padEnd(18)} ${p.detect && !p.detect(ctx) ? 'no export   ' : 'export found'}  ${p.describe || ''}`);
  } else {
    run(id, { dry: args.includes('--dry'), check: args.includes('--check'), records: args.includes('--records') });
  }
}

module.exports = { run };
