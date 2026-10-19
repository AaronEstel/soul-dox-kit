// Twitter/X archives (Settings → Your account → Download an archive of your data), each unzipped under
// _raw/twitter/ (one folder per account; the handle comes from its data/account.js). Records: the account's
// tweets and replies, the replies and mentions it liked (dated by the liked tweet), and its direct messages.
// What a tweet replied to or quoted comes from fetch-twitter-context.js (_raw/twitter-context/).
// Timeline: one line per tweet (not retweets), and one per DM conversation per day.

const fs = require('fs');
const path = require('path');
const { twitterNames } = require('../scripts/lib/twitter-names');
const { loadTwitterContext, pointsAt, likedMentions, stripMentions } = require('../scripts/lib/twitter-context');

const loadJS = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^window\.[^\s]+ = /, ''));
const VIDEO = /\.(mp4|mov|webm)$/i;

// t.co short links -> where they point (the export lists them); attached photos and videos -> [media]
function expandTco(text, t) {
  let out = text || '';
  for (const u of t.entities?.urls || []) if (u.url && u.expanded_url) out = out.split(u.url).join(u.expanded_url);
  for (const m of [...(t.entities?.media || []), ...(t.extended_entities?.media || [])]) if (m.url) out = out.split(m.url).join('[media]');
  return out.replace(/(\[media\]\s*)+/g, '[media] ').trim();
}

// The timeline's version of a tweet: no t.co links, at most 280 characters
function cleanText(text, maxLen = 280) {
  let t = text.replace(/\s*https:\/\/t\.co\/\S+/g, '').trim();
  if (t.length > maxLen) t = t.slice(0, maxLen).replace(/\s+\S*$/, '') + '…';
  return t;
}

// "<id>-<name>" files in a media folder -> Map(id -> [paths])
function mediaById(dir) {
  const m = new Map();
  if (!fs.existsSync(dir)) return m;
  for (const f of fs.readdirSync(dir)) {
    const id = f.split('-')[0];
    (m.get(id) || m.set(id, []).get(id)).push(path.join(dir, f));
  }
  return m;
}
const asAttachment = (p) => ({ type: VIDEO.test(p) ? 'video' : 'photo', path: p });

module.exports = {
  id: 'twitter',
  name: 'Twitter',
  describe: 'Settings → Your account → Download an archive of your data; unzip each into _raw/twitter/<folder>/',
  folder: 'twitter',
  detect: (ctx) => fs.existsSync(path.join(ctx.RAW, 'twitter')),
  dedupe: 'line',
  dump: { post: 'posts', like: 'posts', message: 'thread' },

  *read(ctx) {
    const dir = path.join(ctx.RAW, 'twitter');
    const context = loadTwitterContext(ctx.RAW);
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: ctx.config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const shown = (id) => {
      const c = context.byId.get(id);
      if (c) return `@${c.user} (${fmt.format(new Date(c.at))}): ${stripMentions(c.text).replace(/\n+/g, ' ')}`;
      return context.missing.has(id) ? '[deleted or protected]' : null;
    };
    for (const d of fs.readdirSync(dir)) {
      const data = path.join(dir, d, 'data');
      if (!fs.existsSync(path.join(data, 'account.js'))) continue;
      const acct = loadJS(path.join(data, 'account.js'))[0].account;
      const handle = acct.username;
      const file = `_raw/twitter/${d}/ (${handle})`;   // the viewer reads the whole archive folder
      const names = twitterNames(data);

      if (fs.existsSync(path.join(data, 'tweets.js'))) {
        const media = mediaById(path.join(data, 'tweets_media'));
        for (const { tweet: t } of loadJS(path.join(data, 'tweets.js'))) {
          const to = t.in_reply_to_screen_name ? ` (reply to @${t.in_reply_to_screen_name})` : '';
          const { reply, quotes } = pointsAt(t, acct.accountId);
          const context = [reply && shown(reply) && `\n    ↳ replying to ${shown(reply)}`, ...quotes.map((q) => shown(q) && `\n    ↳ quoting ${shown(q)}`)].filter(Boolean).join('');
          const attachments = (media.get(t.id_str) || []).map(asAttachment);
          let text = expandTco(t.full_text, t);
          if (attachments.length) text = text.replace(/\s*\[media\]\s*/g, ' ').trim();   // shown as the attachments instead
          yield {
            id: `${handle}:tweet:${t.id_str}`, kind: 'post', time: Date.parse(t.created_at),
            thread: `Tweet @${handle}${to}`, text: `${text}${context}`, attachments,
            data: { handle, full: t.full_text || '', replyTo: t.in_reply_to_screen_name || null },
            ref: { file, locator: `tweet ${t.id_str}` },
          };
        }
      }

      for (const l of likedMentions(data, handle, context)) {
        yield {
          id: `${handle}:like:${l.id}`, kind: 'like', time: l.at,
          thread: `Liked reply to @${handle} from ${l.user ? `@${l.user}` : 'someone (not fetched yet)'}`, text: l.text,
          ref: { file, locator: `liked tweet ${l.id}` },
        };
      }

      if (fs.existsSync(path.join(data, 'direct-messages.js'))) {
        const media = mediaById(path.join(data, 'direct_messages_media'));
        // the export can list one conversation as several entries; each entry gets its own day lines, as before
        const threadOf = new Map(), taken = new Map();   // conversation -> section title, numbered when names repeat
        for (const [entry, { dmConversation: c }] of loadJS(path.join(data, 'direct-messages.js')).entries()) {
          const label = names.labelOf(c.conversationId);
          if (!threadOf.has(c.conversationId)) {
            const n = (taken.get(label) || 0) + 1;
            taken.set(label, n);
            threadOf.set(c.conversationId, `Twitter DM @${handle} with ${label}${n > 1 ? ` #${n}` : ''}`);
          }
          for (const { messageCreate: m } of c.messages || []) {
            if (!m || !m.createdAt) continue;
            const ms = Date.parse(m.createdAt);
            if (Number.isNaN(ms)) continue;
            yield {
              id: `${handle}:dm:${m.id}`, kind: 'message', time: ms,
              thread: threadOf.get(c.conversationId),
              author: m.senderId === acct.accountId ? `@${handle}` : names.nameOf(m.senderId) || 'unknown account',
              text: expandTco(m.text, { entities: { urls: (m.urls || []).map((u) => ({ url: u.url, expanded_url: u.expanded })) } }),
              attachments: (media.get(m.id) || []).map(asAttachment),
              data: { handle, with: label, conversation: entry },
              ref: { file, locator: `conversation ${c.conversationId}, message ${m.id}` },
            };
          }
        }
      }
    }
  },

  lines(records) {
    const out = [];
    const dms = new Map();
    for (const r of records) {
      if (r.kind === 'post') {
        if (r.data.full.startsWith('RT @')) continue;
        const text = cleanText(r.data.full);
        if (text) out.push({ label: `Twitter @${r.data.handle}${r.data.replyTo ? ` (reply to @${r.data.replyTo})` : ''}`, text, ref: { file: r.ref.file } });
      } else if (r.kind === 'message') {
        const k = `${r.data.handle}\t${r.data.with}\t${r.data.conversation}`;   // one line per conversation, even when two share a name
        (dms.get(k) || dms.set(k, []).get(k)).push(r);
      }
    }
    for (const [k, rs] of dms) {
      const [handle, who] = k.split('\t');
      out.push({ label: `Twitter DM @${handle}`, aside: `with ${who}`, text: `${rs.length} ${rs.length === 1 ? 'message' : 'messages'}`, ref: { file: rs[0].ref.file } });
    }
    return out;
  },
};
