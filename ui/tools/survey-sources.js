// Survey which raw files the daily entries cite, per event family: path shapes with counts and an example.
// Run from the repo root (or with SOULDOX_ROOT). Used while writing source adapters.
const path = require('path');
const { build } = require('../index');
const { DATA } = require('../../scripts/lib/paths');
const root = path.resolve(process.env.SOULDOX_ROOT || DATA);
const S = build(root);
const shapes = new Map(); // family -> Map(shape -> {n, example})
for (const day of S.days.values()) for (const e of day.events) {
  if (!e.source) continue;
  const shape = e.source.replace(/\d{4}-\d{2}-\d{2}/g, 'DATE').replace(/\d+/g, 'N').replace(/[a-z]+_N/g, 'name_N');
  if (!shapes.has(e.family)) shapes.set(e.family, new Map());
  const m = shapes.get(e.family);
  const rec = m.get(shape) || { n: 0, example: e.source, label: e.label };
  rec.n++; m.set(shape, rec);
}
const fams = [...shapes.entries()].sort((a, b) => [...b[1].values()].reduce((x, r) => x + r.n, 0) - [...a[1].values()].reduce((x, r) => x + r.n, 0));
for (const [fam, m] of fams) {
  const total = [...m.values()].reduce((x, r) => x + r.n, 0);
  console.log(`\n== ${fam} (${total} events, ${m.size} shapes)`);
  for (const [shape, r] of [...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 6)) console.log(`  ${r.n}\t${shape}\n\t  e.g. ${r.example}  [${r.label}]`);
}
