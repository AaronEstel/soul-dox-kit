// Facebook profile updates, friends added and removed, and events, from the Facebook download (JSON) in
// _raw/facebook/extracted/. One record and one timeline line each; events go on the day they happened.
// Invitations the owner didn't answer go on the event's day too; tickets bought through Facebook on the day bought.
// Event pages and groups visited (logged_information/interactions/recently_visited.json) make a line a day each.

const fs = require('fs');
const path = require('path');

const root = (ctx) => path.join(ctx.RAW, 'facebook', 'extracted');
const fix = (s) => (typeof s === 'string' ? Buffer.from(s, 'latin1').toString('utf8') : s);   // as the old parsers did

module.exports = {
  id: 'facebook-activity',
  name: 'Facebook profile, friends and events',
  describe: 'Facebook → Settings → Download your information (JSON, all time); unzip into _raw/facebook/extracted/',
  folder: 'facebook/extracted',
  family: 'facebook',
  detect: (ctx) => fs.existsSync(root(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const json = (rel) => { const f = path.join(root(ctx), rel); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
    const rec = (rel, i, ts, label, text) => ({ id: `${rel}:${i}`, kind: 'activity', time: ts * 1000, data: { label, text }, ref: { file: ctx.rel(path.join(root(ctx), rel)) } });
    const names = ctx.config.owner.displayNames || [];
    const stripName = (t) => names.reduce((s, n) => (s.startsWith(n) ? s.slice(n.length).replace(/^\s+/, '') : s), t);

    const P = 'personal_information/profile_information/profile_update_history.json';
    for (const [i, u] of ((json(P) || {}).profile_updates_v2 || []).entries()) {
      if (u.timestamp) yield rec(P, i, u.timestamp, 'Facebook Profile Update', stripName(fix(u.title || '')));
    }
    const A = 'connections/friends/your_friends.json', R = 'connections/friends/removed_friends.json';
    for (const [i, e] of ((json(A) || {}).friends_v2 || []).entries()) if (e.timestamp) yield rec(A, i, e.timestamp, 'Facebook Friend Added', fix(e.name));
    for (const [i, e] of ((json(R) || {}).deleted_friends_v2 || []).entries()) if (e.timestamp) yield rec(R, i, e.timestamp, 'Facebook Friend Removed', fix(e.name));

    const E = 'your_facebook_activity/events/your_event_responses.json', C = 'your_facebook_activity/events/your_events.json';
    const place = (e) => (e.place ? ` @ ${fix(e.place.name)}` : '');
    const responses = (json(E) || {}).event_responses_v2 || {};
    for (const [key, how] of Object.entries({ events_joined: 'going', events_interested: 'interested', events_declined: 'declined' })) {
      for (const [i, e] of (responses[key] || []).entries()) if (e.start_timestamp) yield rec(E, `${key}:${i}`, e.start_timestamp, `Facebook Event (${how})`, `"${fix(e.name || '')}"${place(e)}`);
    }
    for (const [i, e] of ((json(C) || {}).your_events_v2 || []).entries()) {
      const ts = e.create_timestamp || e.start_timestamp;
      if (ts) yield rec(C, i, ts, 'Facebook Event Created', `"${fix(e.name || '')}"${place(e)}`);
    }

    // invitations, less the events already answered or made
    const answered = new Set([...Object.values(responses).flat(), ...((json(C) || {}).your_events_v2 || [])].map((e) => `${e.name}|${e.start_timestamp}`));
    const I = 'your_facebook_activity/events/event_invitations.json';
    for (const [i, e] of ((json(I) || {}).events_invited_v2 || []).entries()) {
      if (e.start_timestamp && !answered.has(`${e.name}|${e.start_timestamp}`)) yield rec(I, i, e.start_timestamp, 'Facebook Event (invited)', `"${fix(e.name || '')}"`);
    }

    const T = 'your_facebook_activity/events/tickets_purchased.json';
    for (const [i, t] of (json(T) || []).entries()) {
      const v = Object.fromEntries((t.label_values || []).map((l) => [l.label, l.value]));
      if (t.timestamp) yield rec(T, i, t.timestamp, 'Facebook Event Tickets', `${v['Ticket count'] || '?'} ticket${v['Ticket count'] === '1' ? '' : 's'}${v.Total ? `, ${v.Total}` : ''}${v['Ticket provider'] ? ` through ${v['Ticket provider']}` : ''}`);
    }

    const V = 'logged_information/interactions/recently_visited.json';
    for (const s of ((json(V) || {}).visited_things_v2 || [])) {
      const what = /^Events/i.test(s.name) ? 'event' : /^Groups/i.test(s.name) ? 'group' : null;
      if (!what) continue;
      for (const [i, e] of (s.entries || []).entries()) {
        if (e.timestamp && e.data?.name) yield { id: `${V}:${what}:${i}`, kind: 'visit', time: e.timestamp * 1000, data: { what, name: fix(e.data.name) }, ref: { file: ctx.rel(path.join(root(ctx), V)) } };
      }
    }
  },

  lines(records) {
    const out = records.filter((r) => r.kind !== 'visit').map((r) => ({ ...r.data, ref: r.ref }));
    for (const [what, label] of [['event', 'Facebook events looked at'], ['group', 'Facebook groups visited']]) {
      const seen = records.filter((r) => r.kind === 'visit' && r.data.what === what).sort((a, b) => a.time - b.time);
      if (!seen.length) continue;
      const names = [...new Set(seen.map((r) => r.data.name))];
      out.push({ label, aside: `${names.length}`, text: names.slice(0, 15).map((n) => (n.includes('"') ? n : `"${n}"`)).join(', ') + (names.length > 15 ? ` and ${names.length - 15} more` : ''), ref: seen[0].ref });
    }
    return out;
  },
};
