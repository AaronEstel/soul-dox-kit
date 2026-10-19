#!/usr/bin/env node
// Print the full raw content for a period across sources, for reading before
// writing summaries/dossiers. Read-only.
//
// Usage:
//   node scripts/source-dump.js 2009-07            # one month
//   node scripts/source-dump.js 2008               # whole year
//   node scripts/source-dump.js 2009-07 --only=messenger,twitter
//
// Sources so far: facebook posts/notes/comments, messenger (all thread folders, plus the
// encrypted chats from secure storage),
// twitter tweets + DMs, reddit comments/posts/PMs, Google Chat, Keep,
// Instagram DMs, Discord (both sides where a DiscordChatExporter log exists), Telegram, Claude Code prompts, Roam daily pages, old
// blogs (config.blogs), old journals (config.journals), old documents (config.documents), an LG feature phone's texts (config.devices.lgSms) and the
// texts and calls from Android phones (config.devices.smsExports). Twitter replies show the tweet they answer and
// liked replies sit on the day they were posted, once fetch-twitter-context.js has run.
// Add adapters as later years need them. Netflix, Amazon, Google Calendar, YouTube and Meta Quest
// daily entries already carry their full content, so they're read from the daily files.
// Times are shown in config.timezone.

const fs   = require('fs');
const path = require('path');
const { twitterNames } = require('./lib/twitter-names');
const { loadTwitterContext, pointsAt, likedMentions, stripMentions } = require('./lib/twitter-context');
const { dumpRecords } = require('./lib/plugins');
const { loadE2ee } = require('./lib/messenger-e2ee');
const { loadClaudeCode } = require('./lib/claude-code');
const { loadDiscordFull, discordNames, selectMessages, authorName, render, logTitle } = require('./lib/discord-full');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');
const { voiceTag, videoTag } = require('./lib/voice');

const period = process.argv[2];
if (!/^\d{4}(-\d{2})?$/.test(period || '')) {
  console.error('Usage: node scripts/source-dump.js YYYY[-MM] [--only=a,b]');
  process.exit(1);
}
const onlyArg = process.argv.find(a => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;
const want = s => !ONLY || ONLY.has(s);

// _raw/ is gitignored, so from a worktree look upward for it
function findRaw() {
  let dir = DATA;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, '_raw'))) return path.join(dir, '_raw');
    dir = path.dirname(dir);
  }
  throw new Error('_raw/ not found');
}
const RAW = findRaw();
const FB  = path.join(RAW, 'facebook/extracted/your_facebook_activity');

const start = new Date(`${period.length === 4 ? `${period}-01` : period}-01T00:00:00-05:00`).getTime();
const end = (() => {
  const d = new Date(start);
  period.length === 4 ? d.setUTCFullYear(d.getUTCFullYear() + 1) : d.setUTCMonth(d.getUTCMonth() + 1);
  return d.getTime();
})();
const inRange = ms => ms >= start && ms < end;

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false,
});
function stamp(ms) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}

// Facebook exports store UTF-8 bytes as latin1 code points
const fixFb = s => (s && /[\u0080-ÿ]/.test(s) ? Buffer.from(s, 'latin1').toString('utf8') : s || '');
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));

const byDay = {};   // day → [{ms, line}]
const threads = []; // { title, msgs: [{ms, line}] }
function add(ms, line) {
  const { day, time } = stamp(ms);
  (byDay[day] ||= []).push({ ms, line: `[${time}] ${line}` });
}

// ── Facebook posts ──
if (want('facebook')) {
  const postsDir = path.join(FB, 'posts');
  for (const f of fs.existsSync(postsDir) ? fs.readdirSync(postsDir) : []) {
    if (!/^your_posts.*\.json$|^posts_on_other_pages/.test(f)) continue;
    let items = readJson(path.join(postsDir, f));
    if (!Array.isArray(items)) items = Object.values(items).find(Array.isArray) || [];
    for (const p of items) {
      const ms = p.timestamp * 1000;
      if (!inRange(ms)) continue;
      const text = (p.data || []).map(d => fixFb(d.post)).filter(Boolean).join(' ');
      const extras = [];
      for (const a of p.attachments || []) for (const d of a.data || []) {
        if (d.external_context?.url) extras.push(`link: ${d.external_context.url}`);
        if (d.media?.title) extras.push(`media: ${fixFb(d.media.title)}`);
        if (d.media?.description) extras.push(`caption: ${fixFb(d.media.description)}`);
        if (d.text) extras.push(fixFb(d.text));
        if (d.place?.name) extras.push(`place: ${fixFb(d.place.name)}`);
      }
      add(ms, `FB ${fixFb(p.title) || 'post'}: ${text}${extras.length ? ` (${extras.join('; ')})` : ''}`);
    }
  }

  // ── Facebook notes (export repeats each note; keep the longest version) ──
  const nFile = path.join(FB, 'other_activity/notes.json');
  if (fs.existsSync(nFile)) {
    let notes = readJson(nFile);
    if (!Array.isArray(notes)) notes = Object.values(notes).find(Array.isArray) || [];
    const best = {};
    for (const n of notes) {
      const key = `${n.created_timestamp}|${n.title}`;
      if (!best[key] || (n.text || '').length > (best[key].text || '').length) best[key] = n;
    }
    for (const n of Object.values(best)) {
      const ms = n.created_timestamp * 1000;
      const text = fixFb(n.text || '').replace(/<br\s*\/?>/g, '\n').replace(/<li>/g, '- ')
        .replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
      if (inRange(ms) && text) add(ms, `FB note "${fixFb(n.title)}":\n${text}`);
    }
  }

  // ── Facebook comments ──
  const cFile = path.join(FB, 'comments_and_reactions/comments.json');
  if (fs.existsSync(cFile)) {
    const raw = readJson(cFile);
    for (const c of raw.comments_v2 || raw.comments || raw) {
      const ms = c.timestamp * 1000;
      if (!inRange(ms)) continue;
      const text = (c.data || []).map(d => fixFb(d.comment?.comment)).filter(Boolean).join(' ');
      add(ms, `FB ${fixFb(c.title) || 'comment'}: ${text}`);
    }
  }
}

// ── Messenger (every thread folder) ──
if (want('messenger')) {
  const msgRoot = path.join(FB, 'messages');
  for (const folder of ['inbox', 'archived_threads', 'filtered_threads', 'message_requests', 'e2ee_cutover']) {
    const dir = path.join(msgRoot, folder);
    if (!fs.existsSync(dir)) continue;
    for (const t of fs.readdirSync(dir)) {
      const tdir = path.join(dir, t);
      if (!fs.statSync(tdir).isDirectory()) continue;
      const msgs = [];
      let title = t;
      for (const f of fs.readdirSync(tdir).filter(f => /^message_\d+\.json$/.test(f))) {
        const j = readJson(path.join(tdir, f));
        title = fixFb(j.title) || title;
        for (const m of j.messages || []) {
          if (!inRange(m.timestamp_ms)) continue;
          const bits = [fixFb(m.content)];
          if (m.share?.link) bits.push(`[link ${m.share.link}]`);
          if (m.photos?.length) bits.push(`[${m.photos.length} photo]`);
          for (const v of m.videos || []) bits.push(videoTag(v.uri && path.join(RAW, 'facebook/extracted', v.uri)));
          for (const a of m.audio_files || []) bits.push(voiceTag(a.uri && path.join(RAW, 'facebook/extracted', a.uri)));
          if (m.sticker) bits.push('[sticker]');
          const { day, time } = stamp(m.timestamp_ms);
          msgs.push({ ms: m.timestamp_ms, line: `${day} ${time} ${fixFb(m.sender_name)}: ${bits.filter(Boolean).join(' ')}` });
        }
      }
      if (msgs.length) threads.push({ title: `Messenger: ${title} (${folder})`, msgs });
    }
  }
  // chats after they switched to end-to-end encryption, from the separate secure-storage download
  for (const t of loadE2ee(RAW)) {
    const msgs = t.messages.filter(m => inRange(m.ms)).map(m => {
      const { day, time } = stamp(m.ms);
      return { ms: m.ms, line: `${day} ${time} ${m.from}: ${m.text}` };
    });
    if (msgs.length) threads.push({ title: `Messenger: ${t.title} (encrypted)`, msgs });
  }
}

// t.co short links -> where they point (the export lists them); attached photos and videos -> [media]
function expandTco(text, t) {
  let out = text || '';
  for (const u of t.entities?.urls || []) if (u.url && u.expanded_url) out = out.split(u.url).join(u.expanded_url);
  for (const m of [...(t.entities?.media || []), ...(t.extended_entities?.media || [])]) if (m.url) out = out.split(m.url).join('[media]');
  return out.replace(/(\[media\]\s*)+/g, '[media] ').trim();
}

// ── Twitter ──
if (want('twitter')) {
  const loadJS = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^window\.[^\s]+ = /, ''));
  const twDir = path.join(RAW, 'twitter');
  // what he replied to, quoted and liked, from fetch-twitter-context.js
  const ctx = loadTwitterContext(RAW);
  const shown = (id) => {
    const c = ctx.byId.get(id);
    if (c) return `@${c.user} (${stamp(c.at).day}): ${stripMentions(c.text).replace(/\n+/g, ' ')}`;
    return ctx.missing.has(id) ? '[deleted or protected]' : null;
  };
  for (const d of fs.existsSync(twDir) ? fs.readdirSync(twDir) : []) {
    const data = path.join(twDir, d, 'data');
    if (!fs.existsSync(path.join(data, 'account.js'))) continue;
    const acct = loadJS(path.join(data, 'account.js'))[0].account;
    const handle = acct.username;
    const names = twitterNames(data);
    if (fs.existsSync(path.join(data, 'tweets.js'))) {
      for (const { tweet: t } of loadJS(path.join(data, 'tweets.js'))) {
        const ms = Date.parse(t.created_at);
        if (!inRange(ms)) continue;
        const to = t.in_reply_to_screen_name ? ` (reply to @${t.in_reply_to_screen_name})` : '';
        const { reply, quotes } = pointsAt(t, acct.accountId);
        const context = [reply && shown(reply) && `\n    ↳ replying to ${shown(reply)}`, ...quotes.map((q) => shown(q) && `\n    ↳ quoting ${shown(q)}`)].filter(Boolean).join('');
        add(ms, `Tweet @${handle}${to}: ${expandTco(t.full_text, t)}${context}`);
      }
    }
    // replies and mentions he liked, on the day they were posted
    for (const l of likedMentions(data, handle, ctx)) {
      if (!inRange(l.at)) continue;
      add(l.at, `Liked reply to @${handle} from ${l.user ? '@' + l.user : 'someone (not fetched yet)'}: ${l.text}`);
    }
    if (fs.existsSync(path.join(data, 'direct-messages.js'))) {
      for (const { dmConversation: c } of loadJS(path.join(data, 'direct-messages.js'))) {
        const msgs = (c.messages || []).map(m => m.messageCreate).filter(m => m && inRange(Date.parse(m.createdAt)))
          .map(m => {
            const ms = Date.parse(m.createdAt);
            const { day, time } = stamp(ms);
            const who = m.senderId === acct.accountId ? `@${handle}` : names.nameOf(m.senderId) || 'unknown account';
            return { ms, line: `${day} ${time} ${who}: ${expandTco(m.text, { entities: { urls: (m.urls || []).map(u => ({ url: u.url, expanded_url: u.expanded })) } })}` };
          });
        if (msgs.length) threads.push({ title: `Twitter DM @${handle} with ${names.labelOf(c.conversationId)}`, msgs });
      }
    }
  }
}

// ── Reddit (every account folder: comments, posts, private messages) ──
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
}
if (want('reddit')) {
  const rdDir = path.join(RAW, 'reddit');
  for (const acct of fs.existsSync(rdDir) ? fs.readdirSync(rdDir) : []) {
    const dir = path.join(rdDir, acct);
    if (!fs.statSync(dir).isDirectory()) continue;
    const read = f => fs.existsSync(path.join(dir, f)) ? parseCsv(fs.readFileSync(path.join(dir, f), 'utf8')) : [];
    for (const c of read('comments.csv')) {
      const ms = Date.parse(c.date.replace(' UTC', 'Z').replace(' ', 'T'));
      if (inRange(ms)) add(ms, `Reddit u/${acct} comment r/${c.subreddit}: ${c.body}`);
    }
    for (const p of read('posts.csv')) {
      const ms = Date.parse(p.date.replace(' UTC', 'Z').replace(' ', 'T'));
      if (inRange(ms)) add(ms, `Reddit u/${acct} post r/${p.subreddit}: "${p.title}" ${p.body || p.url}`);
    }
    const msgs = read('messages_archive.csv').map(m => ({ ...m, ms: Date.parse(m.date.replace(' UTC', 'Z').replace(' ', 'T')) }))
      .filter(m => inRange(m.ms));
    const byThread = {};
    for (const m of msgs) (byThread[m.thread_id || m.subject] ||= []).push(m);
    for (const [tid, ms] of Object.entries(byThread)) {
      threads.push({
        title: `Reddit PM u/${acct}: ${ms[0].subject} (${tid})`,
        msgs: ms.map(m => { const { day, time } = stamp(m.ms); return { ms: m.ms, line: `${day} ${time} ${m.from} → ${m.to}: ${m.body}` }; }),
      });
    }
  }
}

// ── Google Chat / Hangouts (Takeout) ──
const TAKEOUT = path.join(RAW, 'google/extracted/Takeout');
if (want('gchat')) {
  const gDir = path.join(TAKEOUT, 'Google Chat/Groups');
  // "Wednesday, November 27, 2013 at 12:19:03 AM UTC" → ms
  const parseGDate = s => Date.parse((s || '').replace(/^\w+, /, '').replace(' at ', ' '));
  for (const g of fs.existsSync(gDir) ? fs.readdirSync(gDir) : []) {
    const mf = path.join(gDir, g, 'messages.json');
    if (!fs.existsSync(mf)) continue;
    const info = fs.existsSync(path.join(gDir, g, 'group_info.json')) ? readJson(path.join(gDir, g, 'group_info.json')) : {};
    const name = info.name || (info.members || []).map(m => m.name).filter(n => !config.owner.displayNames.includes(n)).join(', ') || g;
    const msgs = (readJson(mf).messages || []).map(m => ({ ...m, ms: parseGDate(m.created_date) })).filter(m => inRange(m.ms));
    if (!msgs.length) continue;
    threads.push({
      title: `Google Chat: ${name} (${g})`,
      msgs: msgs.map(m => {
        const { day, time } = stamp(m.ms);
        const att = m.attached_files?.length ? ` [${m.attached_files.length} file]` : '';
        return { ms: m.ms, line: `${day} ${time} ${m.creator?.name || '?'}: ${m.text || ''}${att}` };
      }),
    });
  }
}

// ── Google Keep (Takeout) ──
if (want('keep')) {
  const kDir = path.join(TAKEOUT, 'Keep');
  for (const f of fs.existsSync(kDir) ? fs.readdirSync(kDir).filter(f => f.endsWith('.json')) : []) {
    const n = readJson(path.join(kDir, f));
    const ms = Math.floor((n.createdTimestampUsec || n.userEditedTimestampUsec || 0) / 1000);
    if (!inRange(ms)) continue;
    const list = (n.listContent || []).map(i => `${i.isChecked ? '[x]' : '[ ]'} ${i.text}`).join('\n');
    add(ms, `Keep note "${n.title || ''}":\n${[n.textContent, list].filter(Boolean).join('\n')}`);
  }
}

// ── Instagram DMs (same JSON shape as Messenger) ──
if (want('instagram')) {
  const igDir = path.join(RAW, 'Instagram/extracted/your_instagram_activity/messages/inbox');
  for (const t of fs.existsSync(igDir) ? fs.readdirSync(igDir) : []) {
    const dir = path.join(igDir, t);
    if (!fs.statSync(dir).isDirectory()) continue;
    let msgs = [], title = t;
    for (const f of fs.readdirSync(dir).filter(f => /^message_\d+\.json$/.test(f))) {
      const j = readJson(path.join(dir, f));
      title = fixFb(j.title) || title;
      msgs = msgs.concat(j.messages || []);
    }
    msgs = msgs.filter(m => inRange(m.timestamp_ms));
    if (!msgs.length) continue;
    threads.push({
      title: `Instagram DM: ${title} (${t})`,
      msgs: msgs.map(m => {
        const { day, time } = stamp(m.timestamp_ms);
        let text = fixFb(m.content);
        if (!text) text = m.photos ? '[photo]' : m.videos ? '[video]' : m.share ? `[link ${m.share.link || ''}]` : m.audio_files ? '[audio]' : '';
        return { ms: m.timestamp_ms, line: `${day} ${time} ${fixFb(m.sender_name)}: ${text}` };
      }),
    });
  }
}

// ── Discord ──
// The official export holds only the owner's own messages. Where a DiscordChatExporter log exists
// (scripts/export-discord-media.js), use it instead: DMs in full, group channels around the owner's
// own messages. Periods after the log's export date fall back to the official export.
if (want('discord')) {
  const dDir = path.join(RAW, 'discord/extracted/Messages');
  const index = fs.existsSync(path.join(dDir, 'index.json')) ? readJson(path.join(dDir, 'index.json')) : {};
  const full = loadDiscordFull(RAW);
  const dNames = discordNames(path.join(DATA, 'meta/aliases.json'));
  const used = new Set();
  // A log covers the period if it was exported after the period ended, or if it runs at least
  // as late as the official export does for that channel (so the month the export stops in
  // still gets both sides).
  const officialEnd = id => {
    const mf = path.join(dDir, `c${id}`, 'messages.json');
    if (!fs.existsSync(mf)) return 0;
    return Math.max(0, ...readJson(mf).map(m => Date.parse(m.Timestamp.replace(' ', 'T') + 'Z') || 0));
  };
  const covers = log => {
    const last = Date.parse(log.exportedAt || log.messages.at(-1)?.timestamp || 0);
    return last >= end || last >= officialEnd(String(log.channel.id));
  };
  const pushFull = log => {
    const msgs = selectMessages(log, inRange);
    if (!msgs.length) return;
    threads.push({
      title: `Discord: ${logTitle(log, dNames)} (full log, ${msgs.length} messages)`,
      msgs: msgs.map(({ m, ms }) => {
        const { day, time } = stamp(ms);
        return { ms, line: `${day} ${time} ${authorName(m, dNames)}: ${render(m)}` };
      }),
    });
  };
  for (const [id, log] of full) {
    if (!covers(log)) continue;
    used.add(id);
    pushFull(log);
  }
  for (const c of fs.existsSync(dDir) ? fs.readdirSync(dDir) : []) {
    const mf = path.join(dDir, c, 'messages.json');
    if (!fs.existsSync(mf)) continue;
    const id = c.replace(/^c/, '');
    if (used.has(id)) continue; // the full log already printed both sides
    let name = index[id];
    if (!name) {
      const ch = fs.existsSync(path.join(dDir, c, 'channel.json')) ? readJson(path.join(dDir, c, 'channel.json')) : {};
      name = ch.guild ? `#${ch.name} in ${ch.guild.name}` : `DM ${id}`;
    }
    const msgs = readJson(mf).map(m => ({ ...m, ms: Date.parse(m.Timestamp.replace(' ', 'T') + 'Z') })).filter(m => inRange(m.ms));
    if (!msgs.length) continue;
    threads.push({
      title: `Discord: ${name} (${c})`,
      msgs: msgs.map(m => {
        const { day, time } = stamp(m.ms);
        return { ms: m.ms, line: `${day} ${time} ${config.owner.name}: ${m.Contents || ''}${m.Attachments ? ' [attachment]' : ''}` };
      }),
    });
  }
}

// ── Source plugins (sources/*.js; docs/plugins.md): dump: 'thread' as conversations (Telegram), 'posts' as entries ──
{
  const { threads: pt, posts } = dumpRecords(inRange, want);
  for (const t of pt) {
    threads.push({
      title: t.title,
      msgs: t.msgs.map(m => {
        const { day, time } = stamp(m.ms);
        return { ms: m.ms, line: `${day} ${time} ${m.author}: ${m.text}` };
      }),
    });
  }
  for (const p of posts) add(p.ms, p.text);
}

// ── Claude Code: what the owner typed in each project's sessions (saved by parse-claude-code.js) ──
if (want('claude-code')) {
  const { prompts, sessions } = loadClaudeCode(RAW);
  const byProject = {};
  for (const p of prompts) {
    const ms = Date.parse(p.ts);
    if (inRange(ms)) (byProject[p.project] ||= []).push({ ...p, ms });
  }
  for (const [project, list] of Object.entries(byProject)) {
    threads.push({
      title: `Claude Code: ${project}`,
      msgs: list.map(p => {
        const { day, time } = stamp(p.ms);
        const title = sessions[p.session]?.title;
        const text = p.text.length > 4000 ? `${p.text.slice(0, 4000)} …[${p.text.length - 4000} more chars]` : p.text;
        return { ms: p.ms, line: `${day} ${time} ${config.owner.name}${title ? ` ("${title}")` : ''}: ${text}` };
      }),
    });
  }
}

// ── Roam Research daily pages ("Month Dth, YYYY.md"; topic pages are read by following links) ──
if (want('roam')) {
  const rDir = path.join(RAW, 'Roam Research/extracted');
  for (const f of fs.existsSync(rDir) ? fs.readdirSync(rDir) : []) {
    const m = f.match(/^(\w+) (\d+)(?:st|nd|rd|th), (\d{4})\.md$/);
    if (!m) continue;
    const ms = Date.parse(`${m[1]} ${m[2]}, ${m[3]} 12:00:00 GMT-0500`);
    if (!inRange(ms)) continue;
    add(ms, `Roam daily page (${m[1]} ${m[2]}, ${m[3]}):\n${fs.readFileSync(path.join(rDir, f), 'utf8').trim()}`);
  }
}

// ── Old documents (config.documents; see lib/documents.js): each one's text on the day of its last save, a
//    line on the day it was begun, and its dated comments and tracked changes. Files the journals reader
//    covers keep only those last two (their entries print below). ──
if (want('documents')) {
  const { loadDocuments } = require('./lib/documents');
  const { maskPII } = require('./lib/pii');
  const { redactDeadnames } = require('./redact-deadname');
  const CAP = 20000;
  const scrub = s => redactDeadnames(maskPII(s));
  for (const d of loadDocuments(RAW)) {
    const name = d.rel.split('/').slice(-3).join('/');
    const facts = [d.started && `begun ${stamp(d.started).day}`, `last saved ${stamp(d.fileSaved).day}`, d.revisions > 1 && `${d.revisions} saves`,
      d.editMinutes && `${d.editMinutes} min of editing`, d.words && `${d.words} words`].filter(Boolean).join(', ');
    if (inRange(d.fileSaved) && !d.journal) {
      const text = d.text.length > CAP ? `${d.text.slice(0, CAP)}\n…[${d.text.length - CAP} more characters in _raw/${d.rel}]` : d.text;
      add(d.fileSaved, scrub(`Document "${name}" saved (${facts}):\n${text}`));
    }
    if (d.started && inRange(d.started) && stamp(d.started).day !== stamp(d.fileSaved).day) add(d.started, scrub(`Document "${name}" begun (${facts.replace(/^begun [\d-]+, /, '')}; its text is on that day)`));
    for (const c of d.changes) {
      if (c.ms && inRange(c.ms)) add(c.ms, scrub(`${c.type === 'comment' ? 'Comment' : c.type === 'insert' ? 'Tracked insertion' : 'Tracked deletion'} in "${name}": ${c.text}`));
    }
  }
}

// ── Old blogs (config.blogs), recovered from the Wayback Machine ──
if (want('blogs')) {
  const { loadBlogs } = require('./lib/old-blogs');
  for (const blog of loadBlogs(RAW)) {
    for (const p of blog.posts) {
      const ms = Date.parse(p.date);
      if (inRange(ms)) add(ms, `Blog post (${blog.name}) "${p.title}"${p.untimed ? ' (date only)' : ''}:\n${p.text || '(text not archived)'}`);
      for (const c of p.comments) {
        const cms = c.date ? Date.parse(c.date) : NaN;
        if (inRange(cms)) add(cms, `Blog comment (${blog.name}) by ${c.author} on "${p.title}": ${c.text}`);
      }
    }
  }
}

// ── Journals from the external drive backed up in 2012 (2006–2010; see lib/old-journals.js) ──
if (want('journals')) {
  const { loadJournals } = require('./lib/old-journals');
  for (const j of loadJournals(RAW)) {
    const ms = Date.parse(`${j.date}T12:00:00-05:00`);
    if (inRange(ms)) add(ms, `${j.title} (date only; ${j.source}):\n${j.text}`);
  }
}

// ── Text messages from an LG feature phone (see lib/lg-sms.js) and texts and calls
//    from the moto g 5G (2022) (Feb 2018 – Nov 2025; see lib/android-sms.js; short codes left out) ──
if (want('texts')) {
  const { loadLgTexts } = require('./lib/lg-sms');
  const { loadAndroidTexts, loadAndroidCalls } = require('./lib/android-sms');
  const { maskPII } = require('./lib/pii');
  const { redactDeadnames } = require('./redact-deadname');
  for (const t of loadLgTexts(RAW)) {
    if (!inRange(t.ms)) continue;
    const who = t.people.join(' and ');
    add(t.ms, redactDeadnames(maskPII(`Text ${t.sent ? `to ${who}` : `from ${who}`}: ${t.text || '(empty)'}`)));
  }
  for (const t of loadAndroidTexts(RAW)) {
    if (!inRange(t.ms) || t.people.every(p => p === 'a short code')) continue;
    const group = t.people.length > 1 ? ` (group: ${t.people.join(', ')})` : '';
    const att = t.attachments.length ? ` [${t.attachments.join(', ')}]` : '';
    const head = t.sent ? `Text to ${t.people.join(', ') || config.owner.name}` : `Text from ${t.from}${group}`;
    add(t.ms, redactDeadnames(maskPII(`${head}: ${t.text || '(no text)'}${att}`)));
  }
  for (const c of loadAndroidCalls(RAW)) {
    if (!inRange(c.ms) || c.type === 'blocked') continue;
    const len = c.seconds ? `, ${c.seconds < 60 ? `${c.seconds} s` : `${Math.round(c.seconds / 60)} min`}` : '';
    add(c.ms, redactDeadnames(maskPII(`Call with ${c.person} (${c.type}${len})`)));
  }
}

// ── Output ── (links fetch-links.js has read get their title and description after them)
const { loadStore: loadLinks, annotate } = require('./lib/links');
const LINKS = loadLinks(DATA);
for (const day of Object.keys(byDay).sort()) {
  console.log(`\n## ${day}`);
  for (const { line } of byDay[day].sort((a, b) => a.ms - b.ms)) console.log(annotate(line, LINKS));
}
for (const t of threads.sort((a, b) => a.msgs[0].ms - b.msgs[0].ms)) {
  console.log(`\n### ${t.title} — ${t.msgs.length} messages`);
  for (const { line } of t.msgs.sort((a, b) => a.ms - b.ms)) console.log(annotate(line, LINKS));
}
