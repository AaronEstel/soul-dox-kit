// Checks the git fallback of /api/diff for a page read before snapshots existed.
//   SOULDOX_URL=http://127.0.0.1:7779 node tools/check-diff-git.js reader passcode y/2019
const B = (process.env.SOULDOX_URL || 'http://127.0.0.1:7779').replace(/\/$/, '');
const [user = 'reader', pass = 'passcode', id = 'y/2019'] = process.argv.slice(2);
let cookie = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(p, body) {
  const r = await fetch(B + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) } : { headers: { cookie } });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return r.json();
}
(async () => {
  for (let i = 0; i < 60; i++) { try { await call('/api/me'); break; } catch { await sleep(1000); } }
  await call('/api/login', { user, passcode: pass });
  const d = await call(`/api/diff?id=${encodeURIComponent(id)}`);
  console.log(JSON.stringify({ available: d.available, via: d.via, same: d.same, added: d.added, removed: d.removed, reason: d.reason, lines: d.hunks ? d.hunks.length : 0 }));
  if (d.hunks) console.log(d.hunks.filter((h) => h.t !== ' ').slice(0, 6).map((h) => h.t + ' ' + h.s.slice(0, 90)).join('\n'));
})().catch((e) => { console.error(e); process.exit(1); });
