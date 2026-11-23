// Who was in voice channels, from the log scripts/discord_voice_bot.py keeps for the servers its bot is in
// (copied into _raw/discord/voice-log/ by scripts/fetch-discord-voice-log.js). Each person's time in a channel is
// rebuilt from the join, move, leave and "present" lines; overlapping stays in one channel make a call. One record
// per call, one line per server per day:
//   **Discord call log: Game Night**: #General 21:10–23:40: Jo 2 h 30 min, Sam 2 h 30 min (streamed 40 min), Lee 30 min
// Names resolve through meta/aliases.json (platform Discord), else the person's Discord display name; only someone
// the log never named is counted ("1 other"). Bots are left out. When the bot was down, stays open at the time are ended at its last line before
// the gap, and the call is marked "(bot was offline; may have run longer)".

const fs = require('fs');
const path = require('path');

const DIR = (ctx) => path.join(ctx.RAW, 'discord', 'voice-log');
const MERGE_GAP = 5 * 60e3;   // stays in a channel less than this apart are one call
const fmt = (ms) => { const m = Math.round(ms / 60e3); return m < 1 ? 'under a minute' : m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`; };
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');

function clock(tz) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return (ms) => f.format(new Date(ms));
}

module.exports = {
  id: 'discord-voice-log',
  name: 'Discord call log (bot)',
  describe: 'scripts/discord_voice_bot.py running somewhere, copied in by node scripts/fetch-discord-voice-log.js',
  folder: 'discord/voice-log',
  family: 'discord',
  detect: (ctx) => fs.existsSync(DIR(ctx)) && fs.readdirSync(DIR(ctx)).some((f) => f.endsWith('.jsonl')),
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const at = clock(ctx.config.timezone);
    const self = new Set((ctx.config.owner.handles.discord || []).map((h) => h.toLowerCase()));
    const events = [];
    for (const f of fs.readdirSync(DIR(ctx)).filter((f) => f.endsWith('.jsonl')).sort()) {
      for (const line of fs.readFileSync(path.join(DIR(ctx), f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { const e = JSON.parse(line); e.t = Date.parse(e.at); e.file = f; events.push(e); } catch { /* a line cut off mid-write */ }
      }
    }
    events.sort((a, b) => a.t - b.t);
    const lastT = events.length ? events.at(-1).t : 0;

    // each person's stays: { guild, channel, user, from, to, cut, stream, video }
    const open = new Map(), stays = [], names = {};
    let lastSeen = 0;
    const close = (key, t, cut) => {
      const s = open.get(key); if (!s) return;
      for (const k of ['stream', 'video']) if (s[`${k}Since`] != null) { s[k] += t - s[`${k}Since`]; s[`${k}Since`] = null; }
      s.to = t; s.cut = !!cut; stays.push(s); open.delete(key);
    };
    const begin = (e) => {
      const key = `${e.guild_id}:${e.user_id}`;
      open.set(key, { guild_id: e.guild_id, guild: e.guild, channel_id: e.channel_id, channel: e.channel, user: e.user_id, from: e.t, to: null,
        stream: 0, video: 0, streamSince: e.stream ? e.t : null, videoSince: e.video ? e.t : null, file: e.file });
    };
    for (const e of events) {
      if (e.type === 'start') {
        // whoever was open before the restart: ended when the bot last saw anything; "present" lines reopen them
        for (const key of [...open.keys()]) close(key, lastSeen || e.t, true);
        lastSeen = e.t; continue;
      }
      lastSeen = e.t;   // any line, "alive" heartbeats included, shows the bot was up
      if (!e.user_id || e.bot) continue;
      if (e.username) names[e.user_id] = { username: e.username, display: e.display || null };
      const key = `${e.guild_id}:${e.user_id}`;
      if (e.type === 'present') { if (!open.has(key)) begin(e); }
      else if (e.type === 'join') { close(key, e.t); begin(e); }
      else if (e.type === 'move') { close(key, e.t); begin(e); }
      else if (e.type === 'leave') close(key, e.t);
      else if (e.type === 'state') {
        const s = open.get(key); if (!s) { begin(e); continue; }
        for (const k of ['stream', 'video']) {
          if (e[k] && s[`${k}Since`] == null) s[`${k}Since`] = e.t;
          if (!e[k] && s[`${k}Since`] != null) { s[k] += e.t - s[`${k}Since`]; s[`${k}Since`] = null; }
        }
      }
    }
    for (const key of [...open.keys()]) { const s = open.get(key); close(key, lastT); s.ongoing = true; }

    const person = (id) => {
      const u = names[id];
      if (!u) return null;
      if (self.has(u.username.toLowerCase())) return ctx.config.owner.name;
      return ctx.aliases.name('Discord', u.username) || u.display || u.username;
    };

    // overlapping stays in one channel make a call
    const byChannel = new Map();
    for (const s of stays) (byChannel.get(s.channel_id) || byChannel.set(s.channel_id, []).get(s.channel_id)).push(s);
    for (const ss of byChannel.values()) {
      ss.sort((a, b) => a.from - b.from);
      const calls = [];
      for (const s of ss) {
        const c = calls.at(-1);
        if (c && s.from <= c.to + MERGE_GAP) { c.stays.push(s); c.to = Math.max(c.to, s.to); } else calls.push({ from: s.from, to: s.to, stays: [s] });
      }
      for (const c of calls) {
        const people = new Map();
        for (const s of c.stays) {
          const p = people.get(s.user) || { name: person(s.user), ms: 0, stream: 0, video: 0 };
          p.ms += s.to - s.from; p.stream += s.stream; p.video += s.video; people.set(s.user, p);
        }
        const first = c.stays[0];
        yield {
          id: `${first.guild_id}:${first.channel_id}:${c.from}`,
          kind: 'call',
          time: c.from,
          thread: `Discord call log: ${first.guild}`,
          people: [...people.values()].map((p) => p.name).filter(Boolean),
          data: {
            guild: first.guild, channel: first.channel, from: at(c.from), to: at(c.to),
            cut: c.stays.some((s) => s.cut), ongoing: c.stays.some((s) => s.ongoing),
            people: [...people.values()].sort((a, b) => b.ms - a.ms).map((p) => ({ name: p.name, ms: p.ms, stream: p.stream, video: p.video })),
          },
          ref: { file: ctx.rel(path.join(DIR(ctx), first.file)), locator: `#${first.channel} from ${new Date(c.from).toISOString()}` },
        };
      }
    }
  },

  lines(records) {
    const byGuild = new Map();
    for (const r of records) (byGuild.get(r.data.guild) || byGuild.set(r.data.guild, []).get(r.data.guild)).push(r);
    const out = [];
    for (const [guild, rs] of byGuild) {
      rs.sort((a, b) => a.time - b.time);
      const calls = rs.map((r) => {
        const d = r.data;
        const known = d.people.filter((p) => p.name).map((p) => {
          const extra = [p.stream >= 60e3 ? `streamed ${fmt(p.stream)}` : null, p.video >= 60e3 ? `camera ${fmt(p.video)}` : null].filter(Boolean);
          return `${p.name} ${fmt(p.ms)}${extra.length ? ` (${extra.join(', ')})` : ''}`;
        });
        const others = d.people.length - known.length;
        if (others) known.push(others === 1 ? '1 other' : `${others} others`);
        const note = d.ongoing ? ' (still going at the last copy)' : d.cut ? ' (bot was offline; may have run longer)' : '';
        return `#${d.channel} ${d.from}–${d.to}: ${list(known)}${note}`;
      });
      out.push({ label: `Discord call log: ${guild}`, text: calls.join('; '), time: rs[0].time, ref: { file: rs[0].ref.file } });
    }
    return out;
  },
};
