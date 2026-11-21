// Amazon (amazon.com → Request your data), unzipped into _raw/amazon/extracted/: Your Amazon Orders/Order History.csv,
// Digital Content Orders.csv and Digital Borrowed Items.csv (Kindle Unlimited), Your Prime Video Viewing
// Activity/Viewing History.csv and Your Prime Video Library & Purchases/Purchases and Rentals.csv. Order numbers
// only group an order's items; they're never written. Timeline: a line a day for each kind (orders, Prime Video,
// digital purchases, subscription payments, borrows, rentals and purchases); a child profile's viewing is counted.

const fs = require('fs');
const path = require('path');

const base = (ctx) => path.join(ctx.RAW, 'amazon', 'extracted');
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
const truncate = (s, max = 60) => (!s || s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`);
const titles = (ts, max = 3) => { const u = [...new Set(ts)]; return u.length <= max ? u.map((t) => truncate(t, 50)).join(', ') : `${u.slice(0, max).map((t) => truncate(t, 50)).join(', ')} + ${u.length - max} more`; };
const SUBSCRIPTION = [/kindle unlimited/i, /prime video/i, /paramount\+/i, /\bmax\b/i, /showtime/i, /amazon music/i, /audible/i, /alc plan/i];
const ORDERS = 'Your Amazon Orders/Order History.csv', PV = 'Your Prime Video Viewing Activity/Viewing History.csv', DIGITAL = 'Your Amazon Orders/Digital Content Orders.csv', BORROWS = 'Your Amazon Orders/Digital Borrowed Items.csv', PVP = 'Your Prime Video Library & Purchases/Purchases and Rentals.csv';

module.exports = {
  id: 'amazon',
  name: 'Amazon',
  describe: 'amazon.com → Request your data; unzip into _raw/amazon/extracted/',
  folder: 'amazon/extracted',
  detect: (ctx) => fs.existsSync(path.join(base(ctx), ORDERS)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const read = (rel) => { const f = path.join(base(ctx), rel); return fs.existsSync(f) ? parseCsv(fs.readFileSync(f, 'utf8')) : []; };
    const ref = (rel) => ({ file: ctx.rel(path.join(base(ctx), rel)) });
    for (const [i, r] of read(ORDERS).entries()) {
      const day = (r['Order Date'] || '').slice(0, 10);
      if (day && r['Order Status'] !== 'Cancelled') yield { id: `order:${i}`, kind: 'order', day, text: r['Product Name'] || '', data: { order: r['Order ID'], total: r['Total Amount'] }, ref: ref(ORDERS) };
    }
    for (const [i, r] of read(PV).entries()) {
      const day = (r['Playback Start Datetime (UTC)'] || '').slice(0, 10);
      if (day && r.Title && (parseFloat(r['Seconds Viewed']) || 0) >= 60) yield { id: `pv:${i}`, kind: 'view', day, text: r.Title, data: { child: r['Profile Type'] === '"CHILD"' || r['Profile Type'] === 'CHILD' }, ref: ref(PV) };
    }
    const seen = new Set();
    for (const [i, r] of read(DIGITAL).entries()) {
      const price = parseFloat(r.Price) || 0, key = `${r['Order ID']}::${r['Product Name']}`, day = (r['Order Date'] || '').slice(0, 10);
      if (r['Component Type'] !== 'Price Amount' || !price || seen.has(key) || !day) continue;
      seen.add(key);
      yield { id: `digital:${i}`, kind: SUBSCRIPTION.some((p) => p.test(r['Product Name'])) ? 'subscription' : 'digital', day, text: r['Product Name'], data: { price }, ref: ref(DIGITAL) };
    }
    for (const [i, r] of read(BORROWS).entries()) {
      const day = (r['Loan Creation Date'] || '').slice(0, 10);
      if (day) yield { id: `borrow:${i}`, kind: 'borrow', day, text: r.Author && r.Author !== 'Not Available' ? `${r['Product Name']} (${r.Author})` : r['Product Name'], ref: ref(BORROWS) };
    }
    for (const [i, r] of read(PVP).entries()) {
      const day = (r['Origin Time'] || '').slice(0, 10), title = (r.Title || '').replace(/^"|"$/g, '');
      if (day && title) yield { id: `pvp:${i}`, kind: r['Offer Type'] === 'RENTAL' ? 'rental' : 'pvpurchase', day, text: title, ref: ref(PVP) };
    }
  },

  lines(records) {
    const of = (k) => records.filter((r) => r.kind === k);
    const out = [];
    const orders = new Map();
    for (const r of of('order')) { const o = orders.get(r.data.order) || orders.set(r.data.order, { items: [], total: null }).get(r.data.order); if (r.text) o.items.push(r.text); if (r.data.total && !o.total) o.total = r.data.total; }
    if (orders.size) {
      const spent = [...orders.values()].reduce((s, o) => s + (parseFloat(o.total) || 0), 0);
      out.push({ label: 'Amazon order', text: `${orders.size === 1 ? '1 order' : `${orders.size} orders`}${spent > 0 ? ` ($${spent.toFixed(2)})` : ''} — ${titles([...orders.values()].flatMap((o) => o.items), 3)}`, ref: of('order')[0].ref });
    }
    const views = of('view');
    if (views.length) {
      const adult = views.filter((v) => !v.data.child).map((v) => v.text), child = views.filter((v) => v.data.child).map((v) => v.text);
      const parts = [];
      if (adult.length) parts.push(titles(adult));
      if (child.length) parts.push(child.length === 1 ? `toddler: ${truncate(child[0], 40)}` : `toddler: ${child.length} shows`);
      const n = new Set([...adult, ...child]).size;
      out.push({ label: 'Prime Video', text: `${n > 1 ? `${n} titles` : '1 title'} — ${parts.join(' | ')}`, ref: views[0].ref });
    }
    const digital = of('digital');
    if (digital.length) out.push({ label: 'Amazon digital purchase', text: `${titles(digital.map((p) => p.text))} ($${digital.reduce((s, p) => s + p.data.price, 0).toFixed(2)})`, ref: digital[0].ref });
    const subs = of('subscription');
    if (subs.length) out.push({ label: 'Amazon subscription payment', text: `${[...new Set(subs.map((s) => s.text))].join(', ')} ($${subs.reduce((s, p) => s + p.data.price, 0).toFixed(2)})`, ref: subs[0].ref });
    if (of('borrow').length) out.push({ label: 'Kindle Unlimited borrow', text: titles(of('borrow').map((r) => r.text), 3), ref: of('borrow')[0].ref });
    if (of('rental').length) out.push({ label: 'Prime Video rental', text: titles(of('rental').map((r) => r.text)), ref: of('rental')[0].ref });
    if (of('pvpurchase').length) out.push({ label: 'Prime Video purchase', text: titles(of('pvpurchase').map((r) => r.text)), ref: of('pvpurchase')[0].ref });
    return out;
  },
};
