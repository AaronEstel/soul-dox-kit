// Exercise the raw-source adapters: for each event family, take a few cited events and look them up.
//   node tools/check-sources.js [--family Twitter] [--date 2019-06-09] [--per 2]
// SOULDOX_ROOT / SOULDOX_RAW pick the archive and raw folder (a worktree has no _raw of its own).
const path = require('path');
const { build } = require('../index');
const { createSources } = require('../sources');
const { DATA } = require('../../scripts/lib/paths');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const root = path.resolve(process.env.SOULDOX_ROOT || DATA);
const raw = path.resolve(process.env.SOULDOX_RAW || path.join(root, '_raw'));
const S = build(root);
const sources = createSources(raw, { dataDir: path.join(__dirname, '..', 'data'), log: (m) => console.log('  [log]', m), aliases: () => S.aliases });
const per = Number(opt('--per', 2));
const onlyFam = opt('--family', null), onlyDate = opt('--date', null);

const picked = new Map(); // family -> events
const dates = onlyDate ? [onlyDate] : [...S.dates].reverse().filter((_, i) => i % 7 === 0); // spread across the record
for (const d of dates) {
  const day = S.days.get(d); if (!day) continue;
  for (const e of day.events) {
    if (!e.source || (onlyFam && e.family !== onlyFam)) continue;
    if (/\.mbox$/.test(e.source) && !args.includes('--mbox')) continue; // indexing the mailbox takes minutes; opt in
    const list = picked.get(e.family) || [];
    if (list.length >= per) continue;
    if (list.some((x) => x.source === e.source)) continue; // vary the cited files
    list.push({ ...e, date: d }); picked.set(e.family, list);
  }
}
let ok = 0, empty = 0, fail = 0;
for (const [fam, list] of [...picked.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`\n== ${fam}`);
  for (const e of list) {
    const t0 = Date.now();
    const r = sources.lookup({ src: e.source, date: e.date, label: e.label });
    const ms = Date.now() - t0;
    const first = r.records[0];
    const status = r.error || !r.exists ? 'MISSING' : r.building ? 'building' : r.records.length ? 'ok' : (r.note && /No adapter|Could not/.test(r.note) ? 'FAIL' : 'empty');
    if (status === 'ok') ok++; else if (status === 'empty' || status === 'building') empty++; else fail++;
    console.log(`  ${status.padEnd(8)} ${e.date} ${(r.kind || '-').padEnd(12)} ${String(r.records.length).padStart(4)} recs ${String(ms).padStart(5)}ms  ${e.source.slice(0, 90)}`);
    if (r.note) console.log(`           note: ${r.note}`);
    if (first) console.log(`           first: ${[first.time, first.who, (first.text || '').replace(/\s+/g, ' ').slice(0, 110)].filter(Boolean).join(' | ')}`);
    if (r.error) console.log(`           error: ${r.error}`);
  }
}
console.log(`\n${ok} ok, ${empty} empty/building, ${fail} failed`);
