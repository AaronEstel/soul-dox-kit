// Facebook profile updates, friends added and removed, and events, from the Facebook download (JSON) in
// _raw/facebook/extracted/. One record and one timeline line each; events go on the day they happened.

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
  },

  lines: (records) => records.map((r) => ({ ...r.data, ref: r.ref })),
};
