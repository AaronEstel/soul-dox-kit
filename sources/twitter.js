// Twitter/X archives (Settings → Your account → Download an archive of your data), each unzipped under
// _raw/twitter/ (one folder per archive; the handle comes from its data/account.js). Records: the account's
// tweets and replies (a long post's full text from note-tweet.js), the replies and mentions it liked (dated by
// the liked tweet), and its direct messages, one-to-one and group. Archives are read oldest first (folders are
// named by date), and a later archive of the same account adds only what the earlier ones didn't have, so lines
// keep citing the archive they first came from. What a tweet replied to or quoted comes from
// fetch-twitter-context.js (_raw/twitter-context/).
// Timeline: one line per tweet (not retweets), one per DM conversation per day, one per group DM per day, and one
// per day for the likes (dated by the liked tweet; see likedTweets in lib/twitter-context.js); and one each for a
// screen-name change, a deleted tweet the archive kept, and a tweet posted to a community.

const fs = require('fs');
const path = require('path');
const { twitterNames } = require('../scripts/lib/twitter-names');
const { loadTwitterContext, pointsAt, likedTweets, stripMentions, expandTco, cleanText } = require('../scripts/lib/twitter-context');

const loadJS = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^window\.[^\s]+ = /, ''));
const VIDEO = /\.(mp4|mov|webm)$/i;

// "<id>-<name>" files in a media folder -> Map(id -> [paths])
function mediaById(dir) {
  const m = new Map();
  if (!fs.existsSync(dir)) return m;
  for (const f of fs.readdirSync(dir)) {
    if (/\.txt$/i.test(f)) continue;                     // a caption or transcript written beside a media file, not media
    const id = f.split('-')[0];
    (m.get(id) || m.set(id, []).get(id)).push(path.join(dir, f));
  }
  return m;
}
// a DM's text with its links expanded; an attached photo's link to the DM's media page is left out (the attachment shows it)
const dmText = (m) => expandTco(m.text, { entities: { urls: (m.urls || []).map((u) => ({ url: u.url, expanded_url: u.expanded })) } }).replace(/\s*https:\/\/(?:twitter|x)\.com\/messages\/media\/\d+/g, '').trim();
const asAttachment = (p) => ({ type: VIDEO.test(p) ? 'video' : 'photo', path: p });

// note-tweet.js: the full text of posts longer than 280 characters, whose tweets.js copy is cut short. The two
// aren't linked by id; a note is created in the same second as its tweet, and the tweet's text starts the note's.
function noteTexts(data) {
  const f = path.join(data, 'note-tweet.js');
  if (!fs.existsSync(f)) return () => null;
  const bySecond = new Map();
  for (const { noteTweet: n } of loadJS(f)) {
    const s = Math.floor(Date.parse(n.createdAt) / 1000);
    (bySecond.get(s) || bySecond.set(s, []).get(s)).push(n.core?.text || '');
  }
  const start = (s) => s.replace(/^(?:@\w+\s+)+/, '').replace(/https:\/\/t\.co\/\S+/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 40);
  return (t) => {
    const s = Math.floor(Date.parse(t.created_at) / 1000);
    const cands = [s, s - 1, s + 1].flatMap((k) => bySecond.get(k) || []);
    return cands.find((n) => start(n) && start(n) === start(t.full_text || '')) || null;
  };
}

// A group DM's name at a given time (groups get renamed), or its members when it has none yet
function groupNamer(entries, names, owner) {
  const updates = [], members = new Set();
  for (const { messages } of entries) {
    for (const m of messages || []) {
      if (m.conversationNameUpdate) updates.push({ at: Date.parse(m.conversationNameUpdate.createdAt), name: m.conversationNameUpdate.name });
      if (m.messageCreate) members.add(m.messageCreate.senderId);
      for (const k of ['participantsJoin', 'joinConversation']) for (const id of m[k]?.userIds || m[k]?.participantsSnapshot || []) members.add(id);
    }
  }
  updates.sort((a, b) => a.at - b.at);
  const others = [...members].filter((id) => id !== owner);
  const shown = others.map((id) => names.nameOf(id)).filter(Boolean).slice(0, 3), rest = others.length - shown.length;
  const people = shown.length ? `${shown.join(', ')}${rest > 0 ? ` and ${rest} other${rest > 1 ? 's' : ''}` : ''}` : others.length ? `${others.length} people` : 'a group with no one else in it';
  return (ms) => {
    let name = null;
    for (const u of updates) if (u.at <= ms) name = u.name;
    return name ? `"${name}"` : people;
  };
}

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
    const had = new Map();   // account id -> ids an earlier archive already gave (tweets, likes, messages)
    for (const d of fs.readdirSync(dir).sort()) {
      const data = path.join(dir, d, 'data');
      if (!fs.existsSync(path.join(data, 'account.js'))) continue;
      const acct = loadJS(path.join(data, 'account.js'))[0].account;
      const handle = acct.username;
      const file = `_raw/twitter/${d}/ (${handle})`;   // the viewer reads the whole archive folder
      const names = twitterNames(data);
      const seen = had.get(acct.accountId) || had.set(acct.accountId, new Set()).get(acct.accountId);
      const first = (key) => !seen.has(key) && seen.add(key);

      // screen-name changes, deleted tweets and tweets posted to a community (their own files)
      const opt = (f) => (fs.existsSync(path.join(data, f)) ? loadJS(path.join(data, f)) : []);
      for (const { screenNameChange: { screenNameChange: c } = {} } of opt('screen-name-change.js')) {
        if (c?.changedAt && first(`rename:${c.changedAt}`)) yield { id: `${acct.accountId}:rename:${c.changedAt}`, kind: 'extra', time: Date.parse(c.changedAt), text: `@${c.changedFrom} → @${c.changedTo}`, data: { label: 'Twitter screen name changed' }, ref: { file } };
      }
      for (const [f, label] of [['deleted-tweets.js', `Twitter @${handle} (deleted tweet)`], ['community-tweet.js', `Twitter @${handle} (in a community)`]]) {
        for (const { tweet: t } of opt(f)) {
          if (!t?.created_at || !first(`${f}:${t.id_str}`)) continue;
          const text = cleanText(expandTco(t.full_text || '', t));
          yield { id: `${acct.accountId}:${f}:${t.id_str}`, kind: 'extra', time: Date.parse(t.created_at), text, links: (t.entities?.urls || []).map((u) => u.expanded_url).filter(Boolean),
            data: { label: `${label}${t.in_reply_to_screen_name ? ` (reply to @${t.in_reply_to_screen_name})` : ''}` }, ref: { file } };
        }
      }

      if (fs.existsSync(path.join(data, 'tweets.js'))) {
        const media = mediaById(path.join(data, 'tweets_media'));
        const note = noteTexts(data);
        for (const { tweet: t } of loadJS(path.join(data, 'tweets.js'))) {
          if (!first(`tweet:${t.id_str}`)) continue;
          const to = t.in_reply_to_screen_name ? ` (reply to @${t.in_reply_to_screen_name})` : '';
          const { reply, quotes } = pointsAt(t, acct.accountId);
          const context = [reply && shown(reply) && `\n    ↳ replying to ${shown(reply)}`, ...quotes.map((q) => shown(q) && `\n    ↳ quoting ${shown(q)}`)].filter(Boolean).join('');
          const attachments = (media.get(t.id_str) || []).map(asAttachment);
          const long = note(t);
          let text = long ? `${(t.full_text.match(/^(?:@\w+\s+)+/) || [''])[0]}${long}` : expandTco(t.full_text, t);
          if (attachments.length) text = text.replace(/\s*\[media\]\s*/g, ' ').trim();   // shown as the attachments instead
          yield {
            id: `${handle}:tweet:${t.id_str}`, kind: 'post', time: Date.parse(t.created_at),
            thread: `Tweet @${handle}${to}`, text: `${text}${context}`, attachments,
            data: { handle, full: t.full_text || '', replyTo: t.in_reply_to_screen_name || null },
            ref: { file, locator: `tweet ${t.id_str}` },
          };
        }
      }

      // every like; source-dump.js prints the liked replies and mentions, and the rest only with --all (the search
      // index reads them; rollups get the day line's count and top names). Most likes are of people with dossiers,
      // so printing those too would add over half again to a month's dump.
      for (const l of likedTweets(data, handle, context)) {
        if (!first(`like:${l.id}`)) continue;
        const who = l.user ? `@${l.user}` : 'someone (not fetched yet)';
        const name = l.user ? ctx.aliases.name('Twitter', l.user) : null;
        yield {
          id: `${handle}:like:${l.id}`, kind: 'like', time: l.at,
          thread: l.toMe ? `Liked reply to @${handle} from ${who}` : `Liked tweet from ${who}${name ? ` (${name})` : ''}`, text: l.text,
          detail: !l.toMe,
          data: { handle, user: l.user, name, toMe: l.toMe, approx: l.approx },
          ref: { file, locator: `liked tweet ${l.id}${l.approx ? ', liked later than posted (date approximate)' : ''}` },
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
            if (!m || !m.createdAt || !first(`dm:${m.id}`)) continue;
            const ms = Date.parse(m.createdAt);
            if (Number.isNaN(ms)) continue;
            yield {
              id: `${handle}:dm:${m.id}`, kind: 'message', time: ms,
              thread: threadOf.get(c.conversationId),
              author: m.senderId === acct.accountId ? `@${handle}` : names.nameOf(m.senderId) || 'unknown account',
              text: dmText(m),
              attachments: (media.get(m.id) || []).map(asAttachment),
              data: { handle, with: label, conversation: entry },
              ref: { file, locator: `conversation ${c.conversationId}, message ${m.id}` },
            };
          }
        }
      }

      if (fs.existsSync(path.join(data, 'direct-messages-group.js'))) {
        const media = mediaById(path.join(data, 'direct_messages_group_media'));
        const byId = new Map();   // one group can be listed as several entries
        for (const { dmConversation: c } of loadJS(path.join(data, 'direct-messages-group.js'))) (byId.get(c.conversationId) || byId.set(c.conversationId, []).get(c.conversationId)).push(c);
        for (const [id, entries] of byId) {
          const nameAt = groupNamer(entries, names, acct.accountId);
          // a group the owner never wrote in is nearly always spam they were added to (job, crypto and "investment"
          // groups): kept as records, out of the timeline and source-dump.js
          const spoke = entries.some((c) => (c.messages || []).some((m) => m.messageCreate?.senderId === acct.accountId));
          for (const c of entries) {
            for (const { messageCreate: m } of c.messages || []) {
              if (!m || !m.createdAt || !first(`dm:${m.id}`)) continue;
              const ms = Date.parse(m.createdAt);
              if (Number.isNaN(ms)) continue;
              const group = nameAt(ms);
              yield {
                id: `${handle}:groupdm:${m.id}`, kind: 'message', time: ms,
                thread: `Twitter group DM @${handle} in ${group}`,
                author: m.senderId === acct.accountId ? `@${handle}` : names.nameOf(m.senderId) || 'unknown account',
                text: dmText(m),
                attachments: (media.get(m.id) || []).map(asAttachment), shadowed: !spoke,
                data: { handle, group, groupId: id },
                ref: { file, locator: `group conversation ${id}, message ${m.id}` },
              };
            }
          }
        }
      }
    }
  },

  lines(records) {
    const out = [];
    const dms = new Map(), likes = new Map();
    for (const r of records) {
      if (r.kind === 'like') {
        (likes.get(r.data.handle) || likes.set(r.data.handle, []).get(r.data.handle)).push(r);
      } else if (r.kind === 'extra') {
        out.push({ label: r.data.label, text: r.text, ref: { file: r.ref.file } });
      } else if (r.kind === 'post') {
        if (r.data.full.startsWith('RT @')) continue;
        const text = cleanText(r.data.full);
        if (text) out.push({ label: `Twitter @${r.data.handle}${r.data.replyTo ? ` (reply to @${r.data.replyTo})` : ''}`, text, ref: { file: r.ref.file } });
      } else if (r.kind === 'message' && !(r.data.groupId && r.shadowed)) {
        // one line per conversation, even when two share a name
        const k = r.data.groupId ? `g\t${r.data.handle}\t${r.data.group}\t${r.data.groupId}` : `\t${r.data.handle}\t${r.data.with}\t${r.data.conversation}`;
        (dms.get(k) || dms.set(k, []).get(k)).push(r);
      }
    }
    for (const [k, rs] of dms) {
      const [group, handle, who] = k.split('\t');
      const n = `${rs.length} ${rs.length === 1 ? 'message' : 'messages'}`;
      if (group) out.push({ label: `Twitter group DM @${handle}`, aside: `in ${who}`, text: n, ref: { file: rs[0].ref.file } });
      else out.push({ label: `Twitter DM @${handle}`, aside: `with ${who}`, text: n, ref: { file: rs[0].ref.file } });
    }
    // one line per account per day: how many it liked, and whose tweets most. Authors fill in as
    // fetch-twitter-context.js reaches them, so a later run updates the line (unless a rollup has rewritten it).
    for (const [handle, rs] of likes) {
      const by = new Map();
      for (const r of rs) if (r.data.user) { const w = r.data.name || `@${r.data.user}`; by.set(w, (by.get(w) || 0) + 1); }
      const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 3);
      // "from" when every author is named; "including" when some aren't known (deleted, or not fetched yet)
      const all = by.size <= 3 && [...by.values()].reduce((a, b) => a + b, 0) === rs.length;
      const whose = !top.length ? '' : top[0][1] > 1 ? `, most from ${top.map(([w, c]) => (c > 1 ? `${w} (${c})` : w)).join(', ')}`
        : `, ${all ? 'from' : 'including'} ${top.map(([w]) => w).join(', ')}`;
      const ours = new RegExp(`^- \\*\\*Twitter likes @${handle}\\*\\*: \\d+ tweets?(, (most from|including|from) [^—]*)? — \\*Source: [^*]+\\*$`);
      out.push({ label: `Twitter likes @${handle}`, text: `${rs.length} ${rs.length === 1 ? 'tweet' : 'tweets'}${whose}`, ref: { file: rs[0].ref.file }, replaces: (old) => ours.test(old) });
    }
    return out;
  },
};
