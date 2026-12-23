// Telegram Desktop's export: Settings → Advanced → Export Telegram data, "Machine-readable JSON", into
// _raw/telegram/ (result.json beside the chats/ folder of media). One record per message; the timeline gets one
// line per chat per day ("Telegram: Sam: 7 messages"), and source-dump.js prints the conversations. Calls are
// service messages (action phone_call, with duration_seconds when it connected and a discard_reason): each is a
// record in its chat, and the timeline gets a "Telegram call: Sam" line per chat per day. Reactions are records in
// their chat too, on the day reacted ("[reacted 👍 to Sam: "…"]"), counted on the chat's line; a contact joining
// Telegram gets a line of its own.

const fs = require('fs');
const path = require('path');

const SERVICE = 777000;   // Telegram's own notifications (login codes): not a conversation
const file = (ctx) => path.join(ctx.RAW, 'telegram', 'result.json');
// messages since the export, saved in the same shape by scripts/fetch-telegram.js (Telegram's API); the export's
// copy of a message stands when both have it
const apiFile = (ctx) => path.join(ctx.RAW, 'telegram', 'api', 'result.json');

const span = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : s >= 60 ? `${Math.round(s / 60)}m` : `${s}s`);

// A message's text is a string or a list of strings and { type, text } pieces (links, bold, mentions).
const plain = (t) => (Array.isArray(t) ? t.map((p) => (typeof p === 'string' ? p : p.text || '')).join('') : t || '');

// Photos, stickers, voice notes and files; the kit shows each with its transcript or caption when there is one.
function attachments(m, root) {
  const at = (p) => p && !/^\(File not included/.test(p) ? path.join(root, p) : null;
  const out = [];
  if (m.photo) out.push({ type: 'photo', path: at(m.photo) });
  if (m.media_type === 'sticker') out.push({ type: 'sticker', path: at(m.file), label: `[sticker${m.sticker_emoji ? ` ${m.sticker_emoji}` : ''}]` });
  else if (m.media_type === 'voice_message') out.push({ type: 'voice', path: at(m.file), label: `[voice message${m.duration_seconds ? `, ${m.duration_seconds}s` : ''}]` });
  else if (m.media_type === 'video_message') out.push({ type: 'video_message', path: at(m.file) });
  else if (m.media_type === 'animation') out.push({ type: 'gif', path: at(m.file) });
  else if (m.media_type === 'video_file') out.push({ type: 'video', path: at(m.file) });
  else if (m.file && !m.photo) out.push({ type: 'file', path: at(m.file), label: `[file${m.file_name ? `: ${m.file_name}` : ''}]` });
  return out.map((a) => (a.path ? a : (({ path: _, ...rest }) => rest)(a)));
}

// What the message says, with forwards, replies, polls and places marked
function words(m, byId) {
  const bits = [];
  if (m.forwarded_from) bits.push(`[forwarded from ${m.forwarded_from}]`);
  if (m.reply_to_message_id) {
    const r = byId.get(m.reply_to_message_id);
    const quoted = r && plain(r.text).replace(/\s+/g, ' ').slice(0, 80);
    bits.push(quoted ? `[replying to ${r.from || 'message'}: "${quoted}"]` : '[reply]');
  }
  if (m.poll) bits.push(`[poll: ${m.poll.question}]`);
  if (m.location_information) bits.push('[location]');
  return [...bits, plain(m.text)].filter(Boolean).join(' ');
}

module.exports = {
  id: 'telegram',
  name: 'Telegram',
  describe: 'Telegram Desktop → Settings → Advanced → Export Telegram data (Machine-readable JSON); unzip into _raw/telegram/',
  folder: 'telegram',
  detect: (ctx) => fs.existsSync(file(ctx)) || fs.existsSync(apiFile(ctx)),
  dedupe: 'label',
  dump: 'thread',

  *read(ctx) {
    const seen = new Map();   // chat id -> the messages (by id) an earlier file gave
    for (const src of [file(ctx), apiFile(ctx)]) if (fs.existsSync(src)) yield* this.readFile(ctx, src, seen);
  },

  *readFile(ctx, src, seen) {
    const file = () => src;
    const root = path.dirname(src);
    const data = JSON.parse(fs.readFileSync(src, 'utf8'));
    for (const c of data.chats?.list || []) {
      if (c.id === SERVICE) continue;
      const had = seen.get(c.id) || seen.set(c.id, new Map()).get(c.id);
      const fresh = (c.messages || []).filter((m) => !had.has(m.id));
      const msgs = fresh.filter((m) => m.type === 'message' && m.date_unixtime);
      const calls = fresh.filter((m) => m.type === 'service' && m.action === 'phone_call' && m.date_unixtime);
      for (const m of fresh) had.set(m.id, m);
      const byId = had;   // replies may quote a message from the earlier file
      const thread = `Telegram: ${c.name && c.name !== 'null' ? c.name : 'deleted account'}`;
      for (const m of msgs) {
        yield {
          id: `${c.id}:${m.id}`,
          kind: 'message',
          time: Number(m.date_unixtime) * 1000,
          thread,
          author: m.from || 'deleted account',
          text: words(m, byId),
          attachments: attachments(m, root),
          links: (Array.isArray(m.text) ? m.text : []).filter((p) => p && p.type === 'text_link' && p.href).map((p) => p.href),
          ref: { file: ctx.rel(file(ctx)), locator: `chat ${c.id}, message ${m.id}` },
        };
      }
      // reactions: who reacted to what, when (the export keeps the latest few reactors of each emoji)
      for (const m of msgs) for (const r of m.reactions || []) for (const [k, who] of (r.recent || []).entries()) {
        const t = Date.parse(who.date || '');
        if (!Number.isFinite(t)) continue;
        const said = words(m, byId).replace(/\s+/g, ' ');
        yield { id: `${c.id}:${m.id}:reaction:${r.emoji || r.document_id || 'custom'}:${who.from_id || k}`, kind: 'reaction', time: t, thread, author: who.from || 'deleted account',
          text: `[reacted ${r.emoji || '(custom emoji)'} to ${m.from === who.from ? 'their own message' : `${m.from || 'a message'}`}: "${said.slice(0, 80)}${said.length > 80 ? '…' : ''}"]`,
          ref: { file: ctx.rel(file(ctx)), locator: `chat ${c.id}, message ${m.id}` } };
      }
      for (const m of fresh.filter((m) => m.type === 'service' && m.action === 'joined_telegram' && m.date_unixtime)) {
        yield { id: `${c.id}:${m.id}`, kind: 'joined', time: Number(m.date_unixtime) * 1000, thread, author: m.actor || c.name || 'someone', text: '[joined Telegram]', ref: { file: ctx.rel(file(ctx)), locator: `chat ${c.id}, message ${m.id}` } };
      }
      for (const m of calls) {
        const seconds = m.duration_seconds || 0;
        const how = seconds ? span(seconds) : m.discard_reason === 'busy' ? 'declined' : m.discard_reason === 'missed' ? 'missed' : 'no answer';
        yield {
          id: `${c.id}:${m.id}`,
          kind: 'call',
          time: Number(m.date_unixtime) * 1000,
          thread,
          author: m.actor || 'deleted account',
          text: `[call, ${how}]`,
          data: { seconds },
          ref: { file: ctx.rel(file(ctx)), locator: `chat ${c.id}, message ${m.id}` },
        };
      }
    }
  },

  lines(records) {
    const byThread = new Map();
    const calls = new Map();
    const out = [];
    for (const r of records.filter((r) => r.kind === 'joined')) out.push({ label: `Telegram: ${r.author}`, text: 'joined Telegram', ref: { file: r.ref.file } });
    for (const r of records.filter((r) => r.kind === 'message' || r.kind === 'call' || r.kind === 'reaction')) ((r.kind === 'call' ? calls : byThread).get(r.thread) || (r.kind === 'call' ? calls : byThread).set(r.thread, []).get(r.thread)).push(r);
    for (const [thread, rs] of byThread) {
      const n = rs.filter((r) => r.kind === 'message').length, re = rs.length - n;
      // a day with messages keeps its old wording; reactions are added after
      const parts = [...(n ? [`${n} ${n === 1 ? 'message' : 'messages'}`] : []), ...(re ? [`${re} ${re === 1 ? 'reaction' : 'reactions'}`] : [])];
      out.push({ label: thread, text: parts.join(', '), ref: { file: rs[0].ref.file } });
    }
    for (const [thread, rs] of calls) {
      const on = rs.filter((r) => r.data?.seconds), off = rs.length - on.length;
      const bits = [...(on.length ? [`${on.length} ${on.length === 1 ? 'call' : 'calls'} (${span(on.reduce((n, r) => n + r.data.seconds, 0))})`] : []), ...(off ? [`${off} unanswered`] : [])];
      out.push({ label: thread.replace(/^Telegram:/, 'Telegram call:'), text: bits.join(', '), ref: { file: rs[0].ref.file } });
    }
    return out;
  },
};
