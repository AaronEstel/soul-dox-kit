// Facebook profile updates, friends added and removed, and events, from the Facebook download (JSON) in
// _raw/facebook/extracted/. One record and one timeline line each; events go on the day they happened.
// Invitations the owner didn't answer go on the event's day too; tickets bought through Facebook on the day bought.
// Event pages and groups visited (logged_information/interactions/recently_visited.json), searches, and
// Marketplace listings looked at make a line a day each. Groups joined and left, comments and posts in groups,
// Marketplace listings of the owner's own, friend requests sent and declined, and pokes make a line each.

const fs = require('fs');
const path = require('path');
const { manyRoots } = require('../scripts/lib/export-roots');

const root = (ctx) => ctx.exportRoot || path.join(ctx.RAW, 'facebook', 'extracted');
const fix = (s) => (typeof s === 'string' ? Buffer.from(s, 'latin1').toString('utf8') : s);   // as the old parsers did

// read from the full download and from each scheduled export beside it (scripts/lib/export-roots.js)
module.exports = manyRoots({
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

    const arr = (j) => (Array.isArray(j) ? j : Object.values(j || {}).find(Array.isArray) || []);
    const G = 'your_facebook_activity/groups/your_group_membership_activity.json';
    for (const [i, g] of arr(json(G)).entries()) {
      if (g.timestamp && g.title) yield rec(G, i, g.timestamp, 'Facebook Group', fix(g.title).replace(/^You /, '').replace(/\.$/, ''));
    }
    const GC = 'your_facebook_activity/groups/your_comments_in_groups.json';
    for (const [i, g] of arr(json(GC)).entries()) {
      const c = g.data?.[0]?.comment;
      if (g.timestamp && c?.comment) yield rec(GC, i, g.timestamp, `Facebook Group Comment${c.group ? ` (${fix(c.group)})` : ''}`, `"${fix(c.comment).replace(/\s+/g, ' ').slice(0, 300)}"`);
    }
    const GP = 'your_facebook_activity/groups/group_posts_and_comments.json';
    for (const [i, g] of arr(json(GP)).entries()) {
      const post = g.data?.find((d) => d.post)?.post;
      if (g.timestamp && post) yield rec(GP, i, g.timestamp, 'Facebook Group Post', `${stripName(fix(g.title || '')).replace(/\.$/, '')}: "${fix(post).replace(/\s+/g, ' ').slice(0, 300)}"`);
    }
    const MS = 'your_facebook_activity/facebook_marketplace/items_sold.json';
    for (const [i, m] of arr(json(MS)).entries()) {
      if (m.created_timestamp && m.title) yield rec(MS, i, m.created_timestamp, 'Facebook Marketplace', `listed "${fix(m.title)}"${m.price ? ` for ${m.price}` : ''}${m.description ? ` — ${fix(m.description).replace(/\s+/g, ' ').slice(0, 160)}` : ''}`);
    }
    for (const [f, label] of [['connections/friends/sent_friend_requests.json', 'Facebook Friend Request Sent'], ['connections/friends/rejected_friend_requests.json', 'Facebook Friend Request Declined']]) {
      for (const [i, e] of arr(json(f)).entries()) if (e.timestamp && e.name) yield rec(f, i, e.timestamp, label, fix(e.name));
    }
    const PK = 'your_facebook_activity/other_activity/pokes.json';
    for (const [i, p] of arr(json(PK)).entries()) {
      if (p.timestamp) yield rec(PK, i, p.timestamp, 'Facebook Poke', names.includes(fix(p.poker)) ? `poked ${fix(p.pokee)}` : `poked by ${fix(p.poker)}`);
    }
    const PL = "your_facebook_activity/pages/pages_you've_liked.json";
    for (const [i, p] of arr(json(PL)).entries()) if (p.timestamp && p.name) yield rec(PL, i, p.timestamp, 'Facebook Page Liked', fix(p.name));
    const TP = 'your_facebook_activity/posts/places_you_have_been_tagged_in.json';
    for (const [i, p] of arr(json(TP)).entries()) {
      const v = Object.fromEntries((p.label_values || []).map((l) => [l.label, l.value ?? l.timestamp_value]));
      if (v['Visit time'] && v['Place name']) yield rec(TP, i, v['Visit time'], 'Facebook: tagged at a place', fix(v['Place name']));
    }
    // unfollowed (people, pages and groups) and tagged in photos: a line a day each
    const UF = 'preferences/feed/feed.json', UP = "your_facebook_activity/pages/pages_and_profiles_you've_unfollowed.json";
    for (const s of arr(json(UF))) for (const [i, e] of (s.entries || []).entries()) {
      if (e.timestamp && e.data?.name) yield { id: `${UF}:${i}`, kind: 'visit', time: e.timestamp * 1000, data: { what: 'unfollow', name: fix(e.data.name) }, ref: { file: ctx.rel(path.join(root(ctx), UF)) } };
    }
    for (const [i, e] of arr(json(UP)).entries()) {
      if (e.timestamp && e.title) yield { id: `${UP}:${i}`, kind: 'visit', time: e.timestamp * 1000, data: { what: 'unfollow', name: fix(e.title) }, ref: { file: ctx.rel(path.join(root(ctx), UP)) } };
    }
    const PT = "your_facebook_activity/activity_you're_tagged_in/photos_and_videos_you're_tagged_in.json";
    for (const [i, e] of arr(json(PT)).entries()) {
      if (e.timestamp) yield { id: `${PT}:${i}`, kind: 'tagged', time: e.timestamp * 1000, data: {}, ref: { file: ctx.rel(path.join(root(ctx), PT)) } };
    }
    // searches and marketplace listings looked at: a line a day each, like the visits below
    const S = 'logged_information/search/your_search_history.json';
    for (const [i, s] of arr(json(S)).entries()) {
      const q = s.data?.[0]?.text;
      if (s.timestamp && q) yield { id: `${S}:${i}`, kind: 'visit', time: s.timestamp * 1000, data: { what: 'search', name: fix(q) }, ref: { file: ctx.rel(path.join(root(ctx), S)) } };
    }
    const ML = 'your_facebook_activity/facebook_marketplace/your_marketplace_listing_history.json';
    for (const [i, m] of arr(json(ML)).entries()) {
      const v = Object.fromEntries((m.label_values || []).map((l) => [l.label, l.value ?? l.timestamp_value]));
      if (v['Time first viewed'] && v.Title) yield { id: `${ML}:${i}`, kind: 'visit', time: v['Time first viewed'] * 1000, data: { what: 'listing', name: fix(v.Title) }, ref: { file: ctx.rel(path.join(root(ctx), ML)) } };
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
    const out = records.filter((r) => r.kind === 'activity').map((r) => ({ ...r.data, ref: r.ref }));
    const tagged = records.filter((r) => r.kind === 'tagged');
    if (tagged.length) out.push({ label: 'Facebook: tagged in photos', aside: `${tagged.length}`, ref: tagged[0].ref });
    for (const [what, label] of [['event', 'Facebook events looked at'], ['group', 'Facebook groups visited'], ['search', 'Facebook searches'], ['listing', 'Facebook Marketplace listings looked at'], ['unfollow', 'Facebook unfollowed']]) {
      const seen = records.filter((r) => r.kind === 'visit' && r.data.what === what).sort((a, b) => a.time - b.time);
      if (!seen.length) continue;
      const names = [...new Set(seen.map((r) => r.data.name))];
      out.push({ label, aside: `${names.length}`, text: names.slice(0, 15).map((n) => (n.includes('"') ? n : `"${n}"`)).join(', ') + (names.length > 15 ? ` and ${names.length - 15} more` : ''), ref: seen[0].ref });
    }
    return out;
  },
}, 'facebook');
