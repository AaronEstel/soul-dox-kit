// Discord voice: the owner's calls and Go Live streams, which scripts/parse-discord-voice.js saves out of the data
// package's analytics events into _raw/discord/voice-sessions.json. Discord logs how long the owner was in each
// voice channel or call and the most people in it at once, but not who they were. One line per server, DM or group
// call per day:
//   **Discord voice: Game Night**: 2 h 40 min in #general, up to 6 people; watched a stream 25 min
//   **Discord call: Sam**: 1 h 5 min, camera on
// Server and channel names come from the package's Servers/ and Messages/ indexes; a DM's name resolves through
// meta/aliases.json (platform Discord), and is the handle when it doesn't ("a Discord friend" when the package lost it).
// A DM's full chat log (_raw/discord/media/, see discord.js) has a "Call" message for each call, written by whoever
// started it, with the time it ended. Those say who started a call the package knows; give its length where the
// package logged none (before about 2022); and are calls of their own where the package has nothing (calls since
// the package was made, and ones the owner didn't pick up, which read as the minute or two they rang).

const fs = require('fs');
const path = require('path');

const FILE = (ctx) => path.join(ctx.RAW, 'discord', 'voice-sessions.json');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const fmt = (ms) => { const m = Math.round(ms / 60e3); return m < 1 ? 'under a minute' : m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`; };
const { isSelf, authorName, discordNames } = require('../scripts/lib/discord-full');
const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0] || '');

function names(ctx) {
  const ex = path.join(ctx.RAW, 'discord', 'extracted');
  const guilds = readJson(path.join(ex, 'Servers', 'index.json')) || {};
  const channels = {}, dms = {};
  for (const [id, name] of Object.entries(readJson(path.join(ex, 'Messages', 'index.json')) || {})) {
    if (!name) continue;
    const dm = name.match(/^Direct Message with (.+?)(#\d+)?$/);
    if (dm) dms[id] = dm[1];
    else { const m = name.match(/^(.*) in (.+)$/); channels[id] = m ? m[1] : name; }
  }
  for (const g of Object.keys(guilds)) {
    const cs = readJson(path.join(ex, 'Servers', g, 'channels.json'));
    for (const c of Array.isArray(cs) ? cs : []) if (c && c.id && c.name && !channels[c.id]) channels[c.id] = c.name;
  }
  return { guilds, channels, dms };
}

// channel id -> the calls in that DM's chat log: { id, start, end, by, handle (the other person's) }
function logCalls(ctx, channelIds) {
  const dir = path.join(ctx.RAW, 'discord', 'media');
  const people = discordNames(path.join(ctx.DATA, 'meta', 'aliases.json'));
  const out = new Map();
  for (const id of channelIds) {
    const sub = path.join(dir, id);
    if (!fs.existsSync(sub) || !fs.statSync(sub).isDirectory()) continue;
    for (const f of fs.readdirSync(sub).filter((f) => f.endsWith('.json'))) {
      const log = readJson(path.join(sub, f));
      if (!log || !Array.isArray(log.messages) || !/^Direct/i.test(log.channel?.type || '')) continue;
      const other = log.messages.find((m) => !isSelf(m));
      const calls = log.messages.filter((m) => m.type === 'Call' && m.callEndedTimestamp).map((m) => ({
        id: m.id, start: Date.parse(m.timestamp), end: Date.parse(m.callEndedTimestamp), by: authorName(m, people), handle: other?.author?.name || null, file: path.join(sub, f),
      })).filter((c) => c.start && c.end >= c.start);
      if (calls.length) out.set(id, calls);
    }
  }
  return out;
}

module.exports = {
  id: 'discord-voice',
  name: 'Discord voice calls and streams',
  describe: "Discord's data package (Activity/analytics), via node scripts/parse-discord-voice.js",
  folder: 'discord',
  family: 'discord',
  detect: (ctx) => fs.existsSync(FILE(ctx)) || fs.existsSync(path.join(ctx.RAW, 'discord', 'media')),
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const { calls = [], streams = [] } = readJson(FILE(ctx)) || {};
    const n = names(ctx);
    const self = new Set((ctx.config.owner.handles.discord || []).map((h) => h.toLowerCase()));
    const where = (x) => {
      if (x.guild_id) return { label: `Discord voice: ${n.guilds[x.guild_id] || 'a server'}`, channel: n.channels[x.channel_id] || null };
      const handle = n.dms[x.channel_id];
      const group = n.channels[x.channel_id];
      if (x.channel_type === 3 || (!handle && x.channel_type !== 1)) return { label: `Discord group call${group && !/^(None|Unknown)/.test(group) ? `: ${group}` : ''}` };
      if (handle && !self.has(handle.toLowerCase())) return { label: `Discord call: ${ctx.aliases.name('Discord', handle) || handle}` };
      return { label: 'Discord call: a Discord friend' };
    };
    // the package gives some fields as JSON text ("\"Overwatch\"") or an empty list
    const app = (a) => { const s = Array.isArray(a) ? a[0] : a; const t = typeof s === 'string' ? s.replace(/^"+|"+$/g, '').trim() : ''; return t || null; };
    const ref = { file: ctx.rel(FILE(ctx)) };
    // the chat logs' calls, for every DM that has a log
    const media = path.join(ctx.RAW, 'discord', 'media');
    const logged = logCalls(ctx, fs.existsSync(media) ? fs.readdirSync(media) : []);
    const SLACK = 2 * 60e3, used = new Set();
    for (const c of calls) {
      const at = Date.parse(c.start), data = { ...where(c), ms: c.ms, max: c.max_people, video: c.video };
      const hit = !c.guild_id && (logged.get(c.channel_id) || []).find((l) => at >= l.start - SLACK && at <= l.end + SLACK);
      if (hit) {
        used.add(hit.id);
        data.by = hit.by;
        if (!c.ms) { data.ms = hit.end - hit.start; data.whole = true; }   // the package logged no length: the call's own
      }
      yield { id: `call:${c.id}`, kind: 'call', time: at, data, ref: { ...ref, locator: `call ending ${c.end}` } };
    }
    for (const [channel, ls] of logged) {
      for (const l of ls) {
        if (used.has(l.id)) continue;
        const handle = n.dms[channel] || l.handle;
        const label = handle && !self.has(handle.toLowerCase()) ? `Discord call: ${ctx.aliases.name('Discord', handle) || handle}` : 'Discord call: a Discord friend';
        yield { id: `log:${channel}:${l.id}`, kind: 'call', time: l.start, data: { label, ms: l.end - l.start, by: l.by, whole: true, logged: true }, ref: { file: ctx.rel(l.file), locator: `message ${l.id}` } };
      }
    }
    for (const s of streams) {
      yield { id: `stream:${s.id}`, kind: 'stream', time: Date.parse(s.start), data: { ...where(s), ms: s.sec * 1000, role: s.role, app: app(s.app) }, ref: { ...ref, locator: `stream ending ${s.end}` } };
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) (by.get(r.data.label) || by.set(r.data.label, []).get(r.data.label)).push(r);
    const out = [];
    for (const [label, rs] of by) {
      rs.sort((a, b) => a.time - b.time);
      const calls = rs.filter((r) => r.kind === 'call'), parts = [];
      if (calls.length) {
        const chans = [...new Set(calls.map((r) => r.data.channel).filter(Boolean))].map((c) => `#${c}`);
        const max = Math.max(0, ...calls.map((r) => r.data.max || 0));
        // Discord didn't record how long calls lasted before about 2022: those say 0
        const ms = calls.reduce((t, r) => t + r.data.ms, 0);   // (a pre-2022 call rejoined twice counts its length twice: rare)
        let s = ms ? fmt(ms) : calls.length > 1 ? `joined ${calls.length} times` : 'joined';
        if (chans.length) s += ` in ${list(chans)}`;
        if (max > 2 || (max === 2 && label.startsWith('Discord voice'))) s += `, up to ${max} people`;
        else if (max === 1 && label.startsWith('Discord voice')) s += ', alone';
        if (calls.some((r) => r.data.video)) s += ', camera on';
        const by = [...new Set(calls.map((r) => r.data.by).filter(Boolean))];
        if (by.length) s += `, started by ${list(by)}`;
        parts.push(s);
      }
      for (const [role, verb] of [['streamer', 'streamed'], ['viewer', 'watched a stream']]) {
        const ss = rs.filter((r) => r.kind === 'stream' && r.data.role === role);
        if (ss.reduce((t, r) => t + r.data.ms, 0) < 60e3) continue;   // a glance at someone's stream
        const apps = [...new Set(ss.map((r) => r.data.app).filter(Boolean))];
        parts.push(`${verb} ${fmt(ss.reduce((t, r) => t + r.data.ms, 0))}${apps.length ? ` (${list(apps)})` : ''}`);
      }
      out.push({ label, text: parts.join('; '), time: rs[0].time, ref: { file: rs[0].ref.file } });
    }
    return out;
  },
};
