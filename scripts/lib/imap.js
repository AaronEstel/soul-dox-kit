// A small IMAP client: enough to sign in, open a mailbox read-only, search it and fetch messages. One command at
// a time. It never selects a mailbox for writing (EXAMINE, and BODY.PEEK in what callers fetch), so nothing it
// does can mark, move or delete mail.
//
//   const c = await connect({ host: 'imap.gmail.com' });
//   await c.login(user, password);
//   const { uidvalidity } = await c.examine('INBOX');
//   const uids = await c.search('SINCE 1-Jan-2026');
//   for (const m of await c.fetch(uids, 'X-GM-THRID BODY.PEEK[HEADER.FIELDS (DATE FROM)]')) m.uid, m.text, m.literals
//   await c.logout();

const tls = require('tls');

const quote = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;
const LIT = (k) => `\u0000${k}\u0000`;   // where the k-th literal of a response stood in its text

function connect({ host, port = 993, timeout = 120000, socket = null } = {}) {
  return new Promise((resolve, reject) => {
    const sock = socket || tls.connect({ host, port, servername: host });
    let buf = Buffer.alloc(0);
    let cur = { text: '', literals: [] };   // the response being read
    let waiting = null;                     // { tag, untagged: [], resolve, reject } of the command in flight
    let greeted = false, n = 0, closed = null;

    const fail = (err) => {
      closed = err;
      if (waiting) { waiting.reject(err); waiting = null; }
      if (!greeted) reject(err);
      sock.destroy();
    };
    sock.setTimeout(timeout, () => fail(new Error(`no answer from ${host} in ${Math.round(timeout / 1000)} s`)));
    sock.on('error', fail);
    sock.on('close', () => { if (!closed) fail(new Error('the mail server closed the connection')); });

    const onResponse = (r) => {
      if (!greeted) {
        greeted = true;
        if (/^\* OK/i.test(r.text)) resolve(client); else reject(new Error(`unexpected greeting: ${r.text.slice(0, 200)}`));
        return;
      }
      if (!waiting) return;
      if (r.text.startsWith(`${waiting.tag} `)) {
        const w = waiting, rest = r.text.slice(w.tag.length + 1);
        waiting = null;
        if (/^OK/i.test(rest)) w.resolve({ untagged: w.untagged, status: rest }); else w.reject(new Error(rest.slice(0, 300)));
      } else if (r.text.startsWith('* ')) waiting.untagged.push(r);
    };

    // A response is a line, with any literals ({n} at a line's end, then n bytes, then the line carries on)
    sock.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        const eol = buf.indexOf('\r\n');
        if (eol < 0) return;
        const line = buf.toString('utf8', 0, eol);
        const lit = line.match(/\{(\d+)\}$/);
        if (lit) {
          const size = Number(lit[1]), start = eol + 2;
          if (buf.length < start + size) return;   // the literal hasn't all come yet
          cur.text += line.slice(0, lit.index) + LIT(cur.literals.length);
          cur.literals.push(buf.subarray(start, start + size));
          buf = buf.subarray(start + size);
          continue;
        }
        cur.text += line;
        buf = buf.subarray(eol + 2);
        const done = cur;
        cur = { text: '', literals: [] };
        onResponse(done);
      }
    });

    const cmd = (text) => new Promise((res, rej) => {
      if (closed) return rej(closed);
      if (waiting) return rej(new Error('one IMAP command at a time'));
      const tag = `A${++n}`;
      waiting = { tag, untagged: [], resolve: res, reject: rej };
      sock.write(`${tag} ${text}\r\n`);
    });

    const client = {
      cmd,
      login: (user, password) => cmd(`LOGIN ${quote(user)} ${quote(password)}`),
      // -> [{ name, flags }] of every mailbox
      async list() {
        const { untagged } = await cmd('LIST "" "*"');
        return untagged.map((r) => r.text.match(/^\* LIST \(([^)]*)\) (?:"[^"]*"|NIL) (.+)$/i)).filter(Boolean)
          .map((m) => ({ flags: m[1], name: m[2].startsWith('"') ? m[2].slice(1, -1).replace(/\\(.)/g, '$1') : m[2] }));
      },
      // open a mailbox read-only -> { uidvalidity, uidnext, exists }
      async examine(mailbox) {
        const { untagged } = await cmd(`EXAMINE ${quote(mailbox)}`);
        const all = untagged.map((r) => r.text).join('\n');
        const num = (re) => Number((all.match(re) || [])[1] || 0);
        return { uidvalidity: num(/\[UIDVALIDITY (\d+)\]/i), uidnext: num(/\[UIDNEXT (\d+)\]/i), exists: num(/^\* (\d+) EXISTS/im) };
      },
      // -> the UIDs that match, ascending
      async search(criteria) {
        const { untagged } = await cmd(`UID SEARCH ${criteria}`);
        const out = [];
        for (const r of untagged) { const m = r.text.match(/^\* SEARCH(.*)$/i); if (m) out.push(...m[1].trim().split(/\s+/).filter(Boolean).map(Number)); }
        return out.sort((a, b) => a - b);
      },
      // items: what to fetch of each UID, without the parentheses -> [{ uid, text, literals }], a literal's place in
      // the text marked as literalAt(k)
      async fetch(uids, items) {
        if (!uids.length) return [];
        const { untagged } = await cmd(`UID FETCH ${uids.join(',')} (UID ${items})`);
        return untagged.filter((r) => /^\* \d+ FETCH /i.test(r.text))
          .map((r) => ({ uid: Number((r.text.match(/[( ]UID (\d+)/i) || [])[1] || 0), text: r.text, literals: r.literals })).filter((m) => m.uid);
      },
      async logout() { try { await cmd('LOGOUT'); } catch { /* it hangs up either way */ } closed = closed || new Error('logged out'); sock.destroy(); },
    };
  });
}

module.exports = { connect, quote, literalAt: LIT };
