#!/usr/bin/env node
// Who was in the owner's life, week by week: a score per person per week from the full text of every
// conversation source-dump.js prints (texts and calls, Messenger, Twitter and other DMs, group chats, Discord,
// Telegram, replies and Facebook comments). Written to orbit.json in the search index folder, where the viewer's
// Orbit page (#/orbit) reads it.
//
//   node orbit.js              every year with day files
//   node orbit.js --from 2015  only from that year on (the rest of the file is kept)
//   node orbit.js --rescore    re-read nothing; apply new aliases and orbit.ignore to the saved interactions
//
// Scoring, per message: a one-on-one thread counts every message either way toward the other person; a group
// thread counts the others' messages only on days the owner wrote in that thread, at GROUP_WEIGHT and at most
// GROUP_CAP a day each; a call counts as CALL_WEIGHT; the owner's reply to someone's post counts 1, and a reply
// to the owner that the owner liked counts 0.5. Likes of other posts don't count. Names go through
// meta/aliases.json and the dossiers' titles, so a person's handles on different platforms add up.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { DATA, INDEX } = require('./lib/paths');
const config = require('./lib/config');

const DUMP = path.join(__dirname, 'source-dump.js');
const OUT = path.join(INDEX, 'orbit.json');
const EVENTS = path.join(INDEX, 'orbit-events.json');   // every interaction, so --from and --rescore needn't re-read
const GROUP_WEIGHT = 0.4, GROUP_CAP = 15, CALL_WEIGHT = 4, LIKED_REPLY = 0.5;
const KEEP = 400;   // people kept in the file, by total score

// ---- names ---------------------------------------------------------------------------------------------

const norm = (s) => String(s || '').replace(/^@/, '').replace(/\s+/g, ' ').trim().toLowerCase();
const owner = (() => {
  const o = config.owner || {};
  const h = o.handles || {};
  const all = [o.name, ...(o.displayNames || []), 'You', ...Object.values(h).flat()].filter(Boolean);
  return new Set(all.map(norm));
})();
// Senders that aren't one person: lost names ("?", an export's "Facebook user"), bots, bare numbers
const NOBODY = /^(?:\?+|unknown account|an unknown number|unknown|someone(?: \(not fetched yet\))?|facebook user(?: #\d+)?|instagram user|deleted account|\[deleted\]|system|meta ai|grok|chatgpt|claude|assistant|\d[\d\s()+-]{5,})$/i;
const IGNORE = new Set(((config.orbit || {}).ignore || []).map(norm));

function nameIndex() {
  const map = new Map();   // normalized name or handle -> { slug, name }
  let aliases = {};
  try { aliases = JSON.parse(fs.readFileSync(path.join(DATA, 'meta', 'aliases.json'), 'utf8')); } catch { /* none yet */ }
  const add = (k, v) => { const n = norm(k); if (n && !owner.has(n) && !map.has(n)) map.set(n, v); };
  for (const [slug, e] of Object.entries(aliases)) {
    const v = { slug: fs.existsSync(path.join(DATA, 'people', `${slug}.md`)) ? slug : null, name: e.canonical || slug };
    add(e.canonical, v);
    for (const a of e.aliases || []) add(a.name, v);
  }
  const dir = path.join(DATA, 'people');
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.endsWith('.md')) continue;
    const slug = f.slice(0, -3);
    const m = fs.readFileSync(path.join(dir, f), 'utf8').match(/^# (.+)$/m);
    if (m) add(m[1].replace(/\s*\(.*\)\s*$/, ''), { slug, name: m[1].trim() });
  }
  return map;
}

// ---- reading the dump ----------------------------------------------------------------------------------

function dumpYear(year) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [DUMP, String(year), '--all', '--flat'], { cwd: DATA, env: { ...process.env, SOULDOX_DATA: DATA }, maxBuffer: 1 << 30 },
      (err, out) => err ? reject(err) : resolve(out));
  });
}

// "### Twitter DM @me with Jane — 4 messages" -> channel; null for threads that aren't conversations with people
function channelOf(title) {
  if (/^(?:Grok|ChatGPT|Claude|Gemini|Copilot|Perplexity|Character)\b/i.test(title)) return null;
  if (/with an unknown account/i.test(title)) return null;
  const m = title.match(/^(Twitter|Messenger|Discord|Telegram|Instagram|TikTok|Google Chat|Google Voice|Reddit|Signal|WhatsApp|Bluesky|Skype|Zulip|Slack|Snapchat|Hangouts|Kik|LinkedIn)/i);
  return m ? m[1].replace(/^google /i, 'Google ').replace(/^(\w)/, (c) => c.toUpperCase()) : 'Other';
}

// One year's dump -> events { day, who (raw name), score, channel, group }
function parseYear(text) {
  const events = [];
  let mode = null, day = null, thread = null;   // thread: { channel, group, msgs: [{ day, who }] }
  const flush = () => {
    if (!thread || !thread.channel) { thread = null; return; }
    const others = new Set(thread.msgs.filter((m) => !owner.has(norm(m.who))).map((m) => norm(m.who)));
    const group = thread.forceGroup || others.size > 1;
    if (!group) {
      const who = [...others][0];
      if (who) for (const m of thread.msgs) events.push({ day: m.day, who, score: 1, channel: thread.channel, group: false });
    } else {
      const ownerDays = new Set(thread.msgs.filter((m) => owner.has(norm(m.who))).map((m) => m.day));
      const perDay = new Map();
      for (const m of thread.msgs) {
        const who = norm(m.who);
        if (owner.has(who) || !ownerDays.has(m.day)) continue;
        const k = `${m.day}|${who}`;
        const n = (perDay.get(k) || 0) + 1;
        perDay.set(k, n);
        if (n <= GROUP_CAP) events.push({ day: m.day, who, score: GROUP_WEIGHT, channel: thread.channel, group: true });
      }
    }
    thread = null;
  };
  for (const raw of text.split('\n')) {
    let m;
    if ((m = raw.match(/^## (\d{4}-\d{2}-\d{2})$/))) { flush(); mode = 'day'; day = m[1]; continue; }
    if ((m = raw.match(/^### (.+)$/))) {
      flush(); mode = 'thread';
      const title = m[1];
      thread = { channel: channelOf(title), forceGroup: /group DM| in |\(c\d+\)|^Discord: (?!DM with)/.test(title), msgs: [] };
      continue;
    }
    if (mode === 'thread' && thread && (m = raw.match(/^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2} ([^:\n]{1,80}?): /))) { thread.msgs.push({ day: m[1], who: m[2] }); continue; }
    if (mode !== 'day' || !(m = raw.match(/^\[\d{2}:\d{2}\] (.*)$/))) continue;
    const body = m[1];
    if ((m = body.match(/^Text (?:to|from) ([^:(]+?)\s*(?:\(|:|$)/))) {
      for (const who of m[1].split(/,\s*|\s+and\s+/)) if (who.trim()) events.push({ day, who: norm(who), score: 1, channel: 'Texts', group: m[1].includes(',') });
    } else if ((m = body.match(/^Call with ([^:(]+?)\s*(?:\(|:|$)/))) {
      events.push({ day, who: norm(m[1]), score: CALL_WEIGHT, channel: 'Calls', group: false });
    } else if ((m = body.match(/^Tweet @\S+ \(reply to @([A-Za-z0-9_]+)\)/))) {
      events.push({ day, who: norm(m[1]), score: 1, channel: 'Twitter', group: false });
    } else if ((m = body.match(/^Liked reply to @\S+ from @([A-Za-z0-9_]+):/))) {
      events.push({ day, who: norm(m[1]), score: LIKED_REPLY, channel: 'Twitter', group: false });
    } else if ((m = body.match(/^FB .{1,60}? commented on (.{2,60}?)'s? (?:post|photo|status|video|link|album)/))) {
      if (!/^(?:his|her|their) own$/i.test(m[1])) events.push({ day, who: norm(m[1]), score: 1, channel: 'Facebook', group: false });
    }
  }
  flush();
  return events.filter((e) => e.who && !owner.has(e.who) && !NOBODY.test(e.who) && !IGNORE.has(e.who));
}

// ---- weeks -------------------------------------------------------------------------------------------

const DAY_MS = 86400000;
const toMs = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const mondayOf = (d) => { const t = toMs(d); const dow = (new Date(t).getUTCDay() + 6) % 7; return t - dow * DAY_MS; };
const iso = (t) => new Date(t).toISOString().slice(0, 10);

async function main() {
  const fromArg = process.argv.indexOf('--from');
  const days = fs.readdirSync(path.join(DATA, 'timeline', 'daily')).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();
  if (!days.length) { console.error('No day files yet.'); process.exit(1); }
  const first = +days[0].slice(0, 4), last = Math.min(+days[days.length - 1].slice(0, 4), new Date().getFullYear());
  const from = fromArg > 0 ? Math.max(first, +process.argv[fromArg + 1]) : first;

  // Events kept from an earlier run for the years not re-read (--rescore re-reads none: it only re-resolves names)
  const rescore = process.argv.includes('--rescore');
  let kept = [];
  if ((rescore || from > first) && fs.existsSync(EVENTS)) {
    kept = JSON.parse(fs.readFileSync(EVENTS, 'utf8')).filter((e) => rescore || +e.day.slice(0, 4) < from)
      .filter((e) => !owner.has(e.who) && !NOBODY.test(e.who) && !IGNORE.has(e.who));
  } else if (rescore) { console.error('No orbit.json to rescore yet; run without --rescore first.'); process.exit(1); }
  const years = [];
  if (!rescore) for (let y = from; y <= last; y++) years.push(y);
  const results = new Array(years.length);
  let next = 0, done = 0;
  await Promise.all([0, 1, 2].map(async () => {
    while (next < years.length) {
      const i = next++;
      results[i] = parseYear(await dumpYear(years[i]));
      process.stderr.write(`\rread ${++done}/${years.length} years`);
    }
  }));
  process.stderr.write('\n');

  // Resolve names and add up by person and week
  const names = nameIndex();
  const events = kept.concat(...results.map((r) => r.map((e) => ({ day: e.day, who: e.who, s: e.score, c: e.channel, g: e.group ? 1 : 0 }))));
  const people = new Map();
  let w0 = Infinity, w1 = -Infinity;
  for (const e of events) {
    const hit = names.get(e.who);
    const key = hit ? (hit.slug || `a:${norm(hit.name)}`) : `n:${e.who}`;
    let p = people.get(key);
    if (!p) people.set(key, (p = { key, slug: hit ? hit.slug : null, name: hit ? hit.name : null, seen: new Map(), total: 0, ch: {}, group: 0, weeks: new Map(), first: e.day, last: e.day }));
    if (!hit) p.seen.set(e.who, (p.seen.get(e.who) || 0) + 1);
    const w = mondayOf(e.day);
    w0 = Math.min(w0, w); w1 = Math.max(w1, w);
    p.weeks.set(w, (p.weeks.get(w) || 0) + e.s);
    p.total += e.s;
    p.ch[e.c] = (p.ch[e.c] || 0) + e.s;
    if (e.g) p.group += e.s;
    if (e.day < p.first) p.first = e.day;
    if (e.day > p.last) p.last = e.day;
  }
  // A name seen only raw: show it the way it was written most often
  const display = (p) => p.name || [...p.seen.entries()].sort((a, b) => b[1] - a[1])[0][0].replace(/\b\w/g, (c) => c.toUpperCase());
  const ranked = [...people.values()].filter((p) => p.weeks.size >= 2).sort((a, b) => b.total - a.total).slice(0, KEEP);
  const nWeeks = Math.round((w1 - w0) / (7 * DAY_MS)) + 1;
  const round = (x) => Math.round(x * 10) / 10;
  const out = {
    built: new Date().toISOString(),
    owner: (config.owner || {}).name || 'Me',
    start: iso(w0), weeks: nWeeks,
    weights: { group: GROUP_WEIGHT, groupCap: GROUP_CAP, call: CALL_WEIGHT, likedReply: LIKED_REPLY },
    people: ranked.map((p) => ({
      key: p.key, slug: p.slug, name: display(p), total: round(p.total), group: round(p.group),
      first: p.first, last: p.last,
      ch: Object.fromEntries(Object.entries(p.ch).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, round(v)])),
      // [week index, score] pairs, weeks counted from start
      w: [...p.weeks.entries()].sort((a, b) => a[0] - b[0]).map(([t, s]) => [Math.round((t - w0) / (7 * DAY_MS)), round(s)]),
    })),
  };
  fs.mkdirSync(INDEX, { recursive: true });
  fs.writeFileSync(EVENTS, JSON.stringify(events));
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`orbit: ${ranked.length} people over ${nWeeks} weeks (${out.start} on), ${events.length} interactions → ${OUT}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
