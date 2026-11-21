// Smoke test for reading-order navigation, next-unread and diffs against a running server.
//   SOULDOX_URL=http://127.0.0.1:7779 node tools/check-nav.js reader passcode
// Run it from the archive the server serves (it edits one day file there for a moment and puts it back).
const fs = require('fs');
const path = require('path');
const { DATA } = require('../../scripts/lib/paths');
const B = (process.env.SOULDOX_URL || 'http://127.0.0.1:7779').replace(/\/$/, '');
const [user = 'reader', pass = 'passcode'] = process.argv.slice(2);
const root = DATA;
let cookie = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(p, body) {
  const r = await fetch(B + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) } : { headers: { cookie } });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return r.json();
}
const show = (label, v) => console.log(label.padEnd(34), typeof v === 'string' ? v : JSON.stringify(v));
(async () => {
  for (let i = 0; i < 60; i++) { try { await call('/api/me'); break; } catch { await sleep(1000); } }
  await call('/api/login', { user, passcode: pass });
  const nav = async (p) => { const d = await call(p); return `${d.prev ? d.prev.id : '—'}  <  ${p.replace('/api/', '')}  >  ${d.next ? d.next.id : '—'}`; };
  show('last day of June', await nav('/api/day/2019-06-30'));
  show('June summary', await nav('/api/month/2019-06'));
  show('first day of July', await nav('/api/day/2019-07-01'));
  show('last day of Dec', await nav('/api/day/2019-12-31'));
  show('Dec summary', await nav('/api/month/2019-12'));
  show('year summary', await nav('/api/year/2019'));
  show('first day of 2020', await nav('/api/day/2020-01-01'));
  show('year without summary (2005)', await nav('/api/year/2005'));
  show('next unread from 2019-06-08', (await call('/api/next-unread?from=d/2019-06-08')).next);
  const dy = await call('/api/diff?id=y/2019');
  show('diff y/2019 (git fallback)', { available: dy.available, via: dy.via, same: dy.same, added: dy.added, removed: dy.removed, reason: dy.reason });
  // Snapshot path: read a day, add a line to its day file (made, if the day has none: its lines are then all
  // generated), reindex, diff, and put the file back as it was.
  const file = path.join(root, 'timeline', 'daily', '2019-06-10.md');
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const line = '- **Twitter @example**: diff test line — *Source: test*\n';
  await call('/api/read', { id: 'd/2019-06-10' });
  const snaps = fs.readdirSync(path.join(__dirname, '..', 'data', 'snap'));
  show('snapshots after one read', snaps.length);
  try {
    fs.writeFileSync(file, before === null ? `# 2019-06-10\n\n## Events\n${line}` : Buffer.concat([before, Buffer.from(`\n${line}`)]));
    await call('/api/reindex', {});
    const d1 = await call('/api/diff?id=d/2019-06-10');
    show('diff after edit', { via: d1.via, same: d1.same, added: d1.added, removed: d1.removed, last: d1.hunks.filter((h) => h.t !== ' ').map((h) => h.t + h.s.slice(0, 50)) });
    show('day status after edit', (await call('/api/day/2019-06-10')).read);
  } finally {
    if (before === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, before);
  }
  await call('/api/reindex', {});
  show('day status after restore', (await call('/api/day/2019-06-10')).read);
})().catch((e) => { console.error(e); process.exit(1); });
