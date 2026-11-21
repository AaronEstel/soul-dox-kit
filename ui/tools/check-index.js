// Sanity check for the data layer: build the index and print what it found. Run from the archive (the data repo
// or a worktree of it), or with SOULDOX_DATA set to it. Days come from the store as it stands: no export is read.
const fs = require('fs');
const path = require('path');
const { build } = require('../index');
const { DATA: root } = require('../../scripts/lib/paths');
const S = build(root);
console.log('timings', S.timings);
console.log(`built in ${S.buildMs}ms:${S.dates.length} days, ${S.months.size} months, ${S.years.size} years, ${S.people.length} people, ${S.docs.length} docs`);
const noFile = S.dates.filter((d) => !fs.existsSync(path.join(root, 'timeline', 'daily', `${d}.md`))).length;
console.log(`${noFile} days have no file (every line generated from the store)${S.storeEmpty ? '; THE STORE HAS NO GENERATED LINES: days show only their files' : ''}`);
console.log('families:', S.families.map((f) => `${f.name}=${f.total}`).join(' | '));
const topPeople = [...S.people].sort((a, b) => b.total - a.total).slice(0, 25);
console.log('people:', topPeople.map((p) => `${p.name} [${p.patterns.join(', ')}]=${p.total}`).join('\n  '));
const d = S.days.get('2019-06-09') || S.days.get(S.dates[S.dates.length - 1]);
console.log('sample day', d.date, 'events', d.events.length, 'people', d.people);
console.log(JSON.stringify(d.events.slice(0, 3), null, 1));
console.log('month 2019-06 notable:', S.months.get('2019-06')?.notable.length, 'title:', S.months.get('2019-06')?.title);
console.log('year 2019 title:', S.years.get('2019')?.title, 'stamp:', S.years.get('2019')?.stamp?.date);
console.log('mem MB', Math.round(process.memoryUsage().heapUsed / 1e6));
const S2 = build(root);
console.log(`warm rebuild in ${S2.buildMs}ms (${S2.parsed} days parsed again)`, S2.timings);
const S3 = build(root, { sync: new Set([S.dates[S.dates.length - 1]]) });
console.log(`rebuild looking at one day's file in ${S3.buildMs}ms`, S3.timings);
const S4 = build(root, { sync: false });
console.log(`rebuild leaving the days alone in ${S4.buildMs}ms`, S4.timings);
