// Patreon (Settings → Privacy → Download your data), unzipped into _raw/Patreon/extracted/: memberships (when a
// pledge started and ended) and comments. The export leaves some creators unnamed; config.patreon.creatorsByDate
// names them by their pledge's start date ({ 'YYYY-MM-DD': { name, work } }). Timeline: a line per pledge start and
// end, and one a day for comments.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'Patreon', 'extracted');
const M = 'Creators Supported and Details of Support/Campaign Memberships.csv', C = 'Comments/Your Comments.csv';
// RFC 4180 CSV: quoted fields with newlines and doubled quotes
function parseCsv(text) {
  const rows = [];
  let head = null, i = 0;
  const field = () => {
    if (text[i] === '"') { i++; let v = ''; while (i < text.length) { if (text[i] === '"' && text[i + 1] === '"') { v += '"'; i += 2; } else if (text[i] === '"') { i++; break; } else v += text[i++]; } return v; }
    let v = ''; while (i < text.length && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') v += text[i++]; return v.trim();
  };
  while (i < text.length) {
    const fields = [];
    while (i < text.length && text[i] !== '\n' && text[i] !== '\r') { fields.push(field()); if (text[i] === ',') i++; }
    while (i < text.length && (text[i] === '\n' || text[i] === '\r')) i++;
    if (!fields.length || (fields.length === 1 && fields[0] === '')) continue;
    if (!head) { head = fields; continue; }
    rows.push(Object.fromEntries(head.map((h, j) => [h, fields[j] ?? ''])));
  }
  return rows;
}
const dateOf = (ts) => (!ts || ts === 'None' ? null : ts.slice(0, 10));
const money = (cents, cur = 'USD') => (!cents || cents === 'None' ? null : cur === 'USD' ? `$${(parseInt(cents, 10) / 100).toFixed(0)}` : `${(parseInt(cents, 10) / 100).toFixed(0)} ${cur}`);

module.exports = {
  id: 'patreon',
  name: 'Patreon',
  describe: 'patreon.com → Settings → Privacy → Download your data; unzip into _raw/Patreon/extracted/',
  folder: 'Patreon/extracted',
  detect: (ctx) => fs.existsSync(path.join(dir(ctx), M)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const names = (ctx.config.patreon || {}).creatorsByDate || {};
    for (const [i, m] of parseCsv(fs.readFileSync(path.join(dir(ctx), M), 'utf8')).entries()) {
      const start = dateOf(m.pledge_relationship_start);
      if (!start) continue;
      const c = names[start];
      const who = c ? `${c.name} (${c.work})` : 'creator';
      const amount = m.is_free_member === 'True' ? 'free' : money(m.pledge_amount_cents, m.currency_code);
      const ref = { file: ctx.rel(path.join(dir(ctx), M)) };
      yield { id: `start:${i}`, kind: 'pledge', day: start, text: `started supporting ${who}${amount ? ` at ${amount}/month` : ''}`, ref };
      const end = dateOf(m.pledge_relationship_end);
      if (end) yield { id: `end:${i}`, kind: 'pledge', day: end, text: `ended support for ${who} (lifetime: ${money(m.lifetime_support_cents, m.currency_code) || '?'})`, ref };
    }
    const cf = path.join(dir(ctx), C);
    for (const [i, c] of (fs.existsSync(cf) ? parseCsv(fs.readFileSync(cf, 'utf8')) : []).entries()) {
      if ((c.DeletedAt && c.DeletedAt !== 'None') || !dateOf(c.Created)) continue;
      yield { id: `comment:${i}`, kind: 'comment', day: dateOf(c.Created), text: c.Comment.replace(/\n+/g, ' ').slice(0, 200), ref: { file: ctx.rel(cf) } };
    }
  },

  lines(records) {
    const out = records.filter((r) => r.kind === 'pledge').map((r) => ({ label: 'Patreon', text: r.text, ref: r.ref }));
    const cs = records.filter((r) => r.kind === 'comment');
    if (cs.length === 1) out.push({ label: 'Patreon comment', aside: 'Daily Grind', text: `"${cs[0].text}"`, ref: cs[0].ref });
    else if (cs.length) out.push({ label: 'Patreon', aside: 'Daily Grind', text: `${cs.length} comments — "${cs[0].text.slice(0, 120)}…"`, ref: cs[0].ref });
    return out;
  },
};
