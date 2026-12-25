// Keeping the archive current: which exports are due for a fresh copy, what's been requested and not yet
// arrived, what the kit can fetch by itself, and the owner's own reminders. scripts/upkeep.js prints and runs it;
// the viewer's Upkeep page shows it.
//
// An *export* is one thing to fetch (a Google Takeout feeds a dozen source plugins). Each has:
//   every   days between fresh copies (null: a one-off, never due)
//   by      who fetches it:
//             'request'  ask the service, wait for the download, unzip it under _raw/
//             'browser'  taken from a signed-in browser (by hand, or an agent using that browser)
//             'device'   copied from a phone or another computer
//             'script'   the kit fetches it: `run` lists the commands, and scripts/upkeep.js --run runs them when due
//   minutes how long one of its commands may run before it is stopped (30)
//   remote  true for a script job that asks someone else's service (an API, a site). Such a job is held to its
//           interval: it never runs sooner than `every` days after it last ran, not even when named with --only
//           (that takes --force), and one that keeps failing is tried again the next day once, then left until a
//           full interval has passed. A job that hammers a service every morning gets an account flagged.
//   watch   files or folders under _raw/ whose newest date says when the export was last fetched
//   plugins the source plugins that read it; their folders tell which day lines came from it
// Everything here can be changed per archive in soul-dox.config.js: upkeep.exports.<id> = { every, off, how, … },
// or a new id with the same fields. What the owner does with a task (requested, snoozed, notes) and their own
// reminders are kept in meta/upkeep.json in the data repo.

const fs = require('fs');
const path = require('path');
const { DATA, MAIN, RAW, INDEX, KIT } = require('./paths');
const config = require('./config');
const { sourceKey } = require('./rollup-rules');

const DAY = 864e5;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

const node = (script, ...args) => ['node', `scripts/${script}`, ...args];
const EXPORTS = [
  // ---- the kit fetches these ----
  { id: 'viewer', name: 'This viewer', by: 'script', every: 1, plugins: ['viewer'], watch: ['viewer'], run: [node('run-source.js', 'viewer')],
    how: 'What was read, searched, commented on and answered in the viewer, kept in _raw/viewer/.' },
  { id: 'claude-code', name: 'Claude Code prompts', by: 'script', every: 7, plugins: ['claude-code'], watch: ['claude-code/prompts.jsonl'], run: [node('parse-claude-code.js')],
    how: 'Claude Code deletes transcripts after cleanupPeriodDays (30 by default), so this saves what was typed before they go.' },
  { id: 'photos', name: 'Photos (Immich)', by: 'script', every: 7, plugins: ['photos'], watch: ['immich/photos.jsonl'], run: [node('parse-photos.js')], needs: ['IMMICH_URL', 'IMMICH_API_KEY'], minutes: 90,   // a large library takes a while to list
    how: 'Reads the library from your Immich server. Upload and caption new photos first.' },
  { id: 'browser-history', name: 'Browser history', by: 'script', every: 28, plugins: ['browser-history'], watch: ['browser-history'], run: [['powershell', 'scripts/snapshot-browser-history.ps1'], node('run-source.js', 'browser-history')], windows: true,
    how: 'Copies each browser\'s history database before its ~90 days run out. Close the browsers first for a clean copy.' },
  { id: 'bluesky', remote: true, name: 'Bluesky', by: 'script', every: 30, plugins: ['bluesky'], watch: ['bluesky/repo.car'], run: [node('fetch-bluesky.js'), node('parse-bluesky.js')], needsConfig: 'owner.handles.bluesky',
    how: 'Downloads the account\'s public repository. Needs your handle in soul-dox.config.js (owner.handles.bluesky).' },
  { id: 'deviantart', remote: true, name: 'DeviantArt', by: 'script', every: 7, plugins: ['deviantart'], watch: ['deviantart/api'], log: 'deviantart/sync.log', run: [['powershell', 'scripts/sync-deviantart.ps1']], needs: ['DA_CLIENT_ID', 'DA_CLIENT_SECRET'], windows: true,
    how: 'New deviations and favorites through the API. When its login needs renewing: node scripts/deviantart-auth.js' },
  { id: 'gmail', remote: true, name: 'Gmail (new mail)', by: 'script', every: 1, plugins: ['gmail'], watch: ['gmail/imap'], run: [node('fetch-gmail.js'), node('run-source.js', 'gmail')], needs: ['GMAIL_USER', 'GMAIL_APP_PASSWORD'],
    how: 'Reads the mail since the last Google Takeout over IMAP, read-only. Needs the address and an app password (myaccount.google.com/apppasswords) in .env as GMAIL_USER and GMAIL_APP_PASSWORD.' },
  { id: 'spotify-recent', remote: true, name: 'Spotify (recently played)', by: 'script', every: 1, plugins: ['spotify-recent'], watch: ['Spotify/api/recent.jsonl'], run: [node('fetch-spotify-recent.js'), node('run-source.js', 'spotify-recent')], needs: ['SPOTIFY_CLIENT_ID'],
    how: 'What Spotify says was played lately, for the days since the last export. Spotify keeps only the last 50 tracks, so an hourly task fetches it too (install-upkeep.ps1 -Spotify); set up as scripts/fetch-spotify-recent.js describes.' },
  { id: 'xbox', remote: true, name: 'Xbox (games played, achievements)', by: 'script', every: 1, plugins: ['xbox'], watch: ['xbox/xbox-profile.json'], run: [node('fetch-openxbl.js', '--refresh'), node('run-source.js', 'xbox')], needs: ['OPENXBL_API_KEY'],
    how: 'Through OpenXBL (xbl.io, a key in .env): the games played since the last run, their achievements, and the minutes each was running, which run daily is a day\'s play. The profile itself (_raw/xbox/xbox-profile.json) is first saved from xbox.com in a signed-in browser.' },
  { id: 'telegram-api', remote: true, name: 'Telegram (new messages)', by: 'script', every: 1, plugins: ['telegram'], watch: ['telegram/api/result.json'], run: [node('fetch-telegram.js')], needs: ['TELEGRAM_API_ID', 'TELEGRAM_API_HASH'], minutes: 60,
    how: 'Messages since the last export, through Telegram\'s own API (read-only; private chats and private groups). Needs an api_id and api_hash from my.telegram.org in .env, Telethon (pip install telethon), and a one-time sign-in: node scripts/fetch-telegram.js --auth' },
  { id: 'google-calendar', remote: true, name: 'Google Calendar (as it stands)', by: 'script', every: 1, plugins: ['google-calendar'], watch: ['google/calendar-live'], run: [node('fetch-google-calendar.js')], needs: ['GMAIL_USER', 'GMAIL_APP_PASSWORD'],
    how: 'Every calendar of the account, read whole over CalDAV with the address and app password the Gmail job uses (read-only), in place of the Takeout\'s copy.' },
  { id: 'drive-exports', remote: true, name: 'Exports delivered to Google Drive (Takeout, Facebook, Instagram)', by: 'script', every: 1, plugins: ['facebook-activity', 'facebook-comments', 'facebook-posts', 'messenger', 'instagram'], watch: ['meta-drive', 'google/takeout-drive/unpacked.json'], run: [node('pull-drive-exports.js')], needsConfig: 'driveExports.remote', minutes: 240,
    how: 'Scheduled exports that Google Takeout and Meta\'s Accounts Center put in Drive: new ones are brought down through a read-only rclone remote (driveExports.remote) and unpacked. Takeout\'s over _raw/google/extracted/; Meta\'s, which hold only what is new, beside the full download in _raw/meta-drive/.' },
  { id: 'drive-documents', remote: true, name: 'Google Drive documents (as they change)', by: 'script', every: 1, plugins: ['google-drive', 'documents'], watch: ['google/drive-live/state.json'], run: [node('fetch-google-drive.js')], needsConfig: 'driveDocuments.remote', minutes: 30,
    how: 'Lists Drive through a read-only rclone remote (driveDocuments.remote) and saves the documents modified since the last Takeout\'s copy, with a row for each day one changed: _raw/google/drive-live/. One listing a run; nothing in Drive is changed.' },
  { id: 'steam-api', remote: true, name: 'Steam play time and friends (Web API)', by: 'script', every: 1, plugins: ['steam'], watch: ['steam/steam-api.json', 'steam/playtime-state.json'], run: [node('fetch-steam-api.js'), node('run-source.js', 'steam')], needs: ['STEAM_API_KEY'],
    how: 'Each game\'s total play time, kept daily so that a day\'s play is the difference (three or four requests a run), achievements unlocked in the games played when the profile\'s game details are public, and friends with friends-since dates. Purchases and the account pages come from the browser (see Steam).' },
  { id: 'discord-expressions', remote: true, name: 'Discord server sounds, emojis and stickers', by: 'script', every: 30, plugins: ['discord-expressions'], watch: ['discord/expressions'], run: [node('fetch-discord-expressions.js')], needs: ['DISCORD_BOT_TOKEN'], needsConfig: 'discord.expressionServers',
    how: 'Through a bot (DISCORD_BOT_TOKEN), for the servers it has been invited to: saves the soundboard, custom emojis and stickers of the servers in discord.expressionServers, dated by when each was added. Discord shows only what a server has now, so fetching often catches what is later removed.' },
  { id: 'discord-voice-chats', remote: true, name: 'Discord voice-channel chats', by: 'script', every: 7, plugins: ['discord'], watch: ['discord/media'], run: [node('refresh-discord-voice-chats.js')], needs: ['DISCORD_TOKEN'], needsConfig: 'discord.voiceChatServers', minutes: 60,
    how: 'Exports again the side-chats of the voice channels in the servers listed in discord.voiceChatServers, new channels included (needs DiscordChatExporter).' },
  { id: 'discord-voice-log', name: 'Discord call log (bot)', by: 'script', every: 1, plugins: ['discord-voice-log'], watch: ['discord/voice-log'], run: [node('fetch-discord-voice-log.js')], needsConfig: 'discord.voiceLog',
    how: 'Copies the log of who was in voice channels that scripts/discord_voice_bot.py keeps for the servers its bot was invited to, and the messages it logs there once the bot has the Message Content intent.' },
  { id: 'discord-cache', name: 'Discord conversations cached on this computer', by: 'script', every: 1, plugins: ['discord'], watch: ['discord/extra/cache.jsonl'], run: [node('snapshot-discord-cache.js')],
    how: 'Reads the Discord app\'s own cache on this computer (it asks Discord nothing): the last messages of each conversation opened lately, both sides. Patchy, but it is the other side of DMs, which the data package leaves out.' },
  { id: 'notifications', name: 'Notifications (this computer, and the phone through Phone Link)', by: 'script', every: 1, plugins: ['notifications'], watch: ['notifications'], run: [node('snapshot-notifications.js'), node('run-source.js', 'notifications')], needsConfig: 'notifications.apps', windows: true,
    how: 'Saves the notifications Windows holds from the apps named in notifications.apps: the other side of chats whose exports hold only yours. A notification is gone once dismissed, so a task saves them every minute too (install-upkeep.ps1 -Notifications).' },
  { id: 'phone-link', name: 'Phone texts and notifications (Phone Link)', by: 'script', every: 1, plugins: ['texts', 'notifications'], watch: ['old-devices/phone-link/sms-ie/messages.ndjson'], run: [node('snapshot-phone-link.js')], windows: true,
    how: 'Reads the databases Phone Link keeps on this computer (it asks nothing of anyone): the phone\'s recent SMS and MMS, both directions, and the notifications of the phone apps named in notifications.phonePackages. Phone Link holds about a month, so this runs daily. List old-devices/phone-link in devices.smsExports.' },
  { id: 'context', name: 'Weather and news around each day', by: 'script', every: 7, plugins: [], watch: ['context/weather', 'context/news'], run: [node('fetch-context.js')], needsConfig: 'context.places', minutes: 30,
    how: 'Fetches the weather where you lived (Open-Meteo, from the towns in context.places) and each day\'s news (Wikipedia\'s Current events portal) for the days not yet saved. They show above each day in the viewer and in what rollups read; they are not a source and make no day lines.' },
  { id: 'backup', name: 'Backup of the exports', by: 'script', every: 1, plugins: [], watch: ['upkeep/backup.json'], run: [node('backup-raw.js')], needsConfig: 'backup.remote', minutes: 200,
    how: 'Mirrors _raw/ to the rclone remote named in soul-dox.config.js (backup.remote), keeping changed and deleted files under _versions/. The exports are in no repository, so without this there is one copy of them.' },

  // ---- ask the service ----
  { id: 'google-takeout', name: 'Google Takeout', by: 'request', every: 90, arrives: 2, url: 'https://takeout.google.com/',
    plugins: ['gmail', 'google-activity', 'google-calendar', 'google-chat', 'google-drive', 'google-fit', 'google-games', 'google-keep', 'google-maps', 'google-play', 'google-voice', 'youtube', 'chrome', 'chrome-bookmarks', 'google-tasks'],
    watch: ['google/extracted/Takeout'], keys: ['google/Mail'], after: [node('parse-gmail.js')],
    how: 'Select everything, My Activity as HTML. Takeout can also schedule an export every 2 months for a year. Unzip into _raw/google/extracted/.' },
  { id: 'facebook', name: 'Facebook and Messenger', by: 'request', every: 180, arrives: 2, url: 'https://accountscenter.facebook.com/info_and_permissions/dyi',
    plugins: ['facebook-activity', 'facebook-comments', 'facebook-posts', 'facebook-dating', 'messenger'], watch: ['facebook/extracted'],
    how: 'Download your information: JSON, all time, high quality. Unzip into _raw/facebook/extracted/.' },
  { id: 'messenger-e2ee', name: 'Messenger encrypted chats', by: 'request', every: 180, arrives: 1, plugins: ['messenger-e2ee'], watch: ['facebook-e2ee/extracted'],
    how: 'Messenger → Privacy & safety → End-to-end encrypted chats → Message storage → Download secure storage data. Unzip into _raw/facebook-e2ee/extracted/.' },
  { id: 'instagram', name: 'Instagram', by: 'request', every: 180, arrives: 2, url: 'https://accountscenter.instagram.com/info_and_permissions/dyi', plugins: ['instagram'], watch: ['Instagram/extracted'],
    how: 'Download your information: JSON, all time. Unzip into _raw/Instagram/extracted/.' },
  { id: 'meta-quest', name: 'Meta Quest', by: 'request', every: 365, arrives: 2, url: 'https://accountscenter.meta.com/info_and_permissions/dyi', plugins: ['meta-quest'], watch: ['meta/extracted'],
    how: 'Download your information for the Meta account. Unzip into _raw/meta/extracted/.' },
  { id: 'twitter', name: 'Twitter / X archive', by: 'request', every: 90, arrives: 2, url: 'https://x.com/settings/download_your_data', plugins: ['twitter', 'grok'], watch: ['twitter'],
    how: 'Each archive goes in its own folder under _raw/twitter/; later ones only add what earlier ones lacked.' },
  { id: 'discord', name: 'Discord data package', by: 'request', every: 180, arrives: 14, plugins: ['discord', 'discord-games', 'discord-voice', 'discord-activity'], watch: ['discord/extracted'], after: [node('parse-discord-games.js'), node('parse-discord-voice.js'), node('parse-discord-activity.js')],
    how: 'User Settings → Data & Privacy → Request all of my data. It can take two weeks. Unzip into _raw/discord/extracted/.' },
  { id: 'reddit', name: 'Reddit', by: 'request', every: 180, arrives: 7, url: 'https://www.reddit.com/settings/data-request', plugins: ['reddit'], watch: ['reddit'],
    how: 'One request per account; unzip each into _raw/reddit/<account>/.' },
  { id: 'tiktok', name: 'TikTok', by: 'request', every: 180, arrives: 3, url: 'https://www.tiktok.com/setting/download-your-data', plugins: ['tiktok'], watch: ['tiktok/extracted'],
    how: 'Request data as JSON. Unzip into _raw/tiktok/extracted/.' },
  { id: 'spotify', name: 'Spotify extended streaming history', by: 'request', every: 180, arrives: 30, url: 'https://www.spotify.com/account/privacy/', plugins: ['spotify'], watch: ['Spotify/extracted'],
    how: 'Tick "Extended streaming history"; it can take 30 days. Unzip into _raw/Spotify/extracted/.' },
  { id: 'spotify-account', name: 'Spotify account data', by: 'request', every: 180, arrives: 5, url: 'https://www.spotify.com/account/privacy/', plugins: ['spotify-account', 'spotify-library'], watch: ['Spotify/extracted_2'],
    how: 'Tick "Account data" (the last year of plays, sooner than the extended history). Unzip into _raw/Spotify/extracted_2/.' },
  { id: 'netflix', name: 'Netflix', by: 'request', every: 180, arrives: 1, url: 'https://www.netflix.com/account/getmyinfo', plugins: ['netflix'], watch: ['netflix'],
    how: 'Account → Security → Download your personal information. Unzip into _raw/netflix/extracted/ and move the contents of its one numbered folder up into extracted/.' },
  { id: 'amazon', name: 'Amazon (orders, Alexa, Kindle)', by: 'request', every: 180, arrives: 5, url: 'https://www.amazon.com/hz/privacy-central/data-requests/preview.html', plugins: ['amazon', 'amazon-activity', 'alexa', 'kindle'], watch: ['amazon/extracted'],
    how: 'Request your data → All your data. It comes as several zips: unzip every one into _raw/amazon/extracted/ (Alexa and searches are in the larger ones).' },
  { id: 'nintendo', name: 'Nintendo', by: 'request', every: 365, arrives: 45, url: 'https://www.nintendo.com/privacy-request/', plugins: ['nintendo'], watch: ['nintendo/extracted'],
    how: 'Sign in and fill in the access-request form; the zip comes some weeks later. Unzip into _raw/nintendo/extracted/.' },
  { id: 'linkedin', name: 'LinkedIn', by: 'request', every: 365, arrives: 2, url: 'https://www.linkedin.com/mypreferences/d/download-my-data', plugins: ['linkedin'], watch: ['LinkedIn/extracted'],
    how: 'Settings → Data privacy → Get a copy of your data (the larger archive). Unzip into _raw/LinkedIn/extracted/.' },
  { id: 'snapchat', name: 'Snapchat', by: 'request', every: 365, arrives: 2, url: 'https://accounts.snapchat.com/accounts/downloadmydata', plugins: ['snapchat'], watch: ['snapchat/extracted'],
    how: 'My Data, with JSON files included. Unzip into _raw/snapchat/extracted/.' },
  { id: 'google-timeline', name: 'Google Maps Timeline (places visited)', by: 'device', every: 30, plugins: ['google-timeline'], watch: ['google/timeline'], after: [node('fetch-timeline-places.js')],
    how: 'On the phone: Settings → Location → Location services → Timeline → Export Timeline data. It lives only on the phone, so no Takeout has it. Put the file in _raw/google/timeline/ (any name starting with Timeline).' },
  { id: 'signal', name: 'Signal', by: 'device', every: 180, plugins: ['signal'], watch: ['signal'], after: [node('parse-signal.js')],
    how: 'On the phone: Signal → Settings → Backups → On-device backups; copy the SignalBackups folder into _raw/signal/. The recovery key goes in .env as SIGNAL_KEY.' },
  { id: 'microsoft', name: 'Microsoft / Xbox activity', by: 'request', every: 180, arrives: 1, url: 'https://account.microsoft.com/privacy/download-data', plugins: ['microsoft'], watch: ['microsoft/extracted'],
    how: 'Privacy dashboard → Download your data. Unzip into _raw/microsoft/extracted/.' },
  { id: 'chatgpt', name: 'ChatGPT', by: 'request', every: 60, arrives: 1, url: 'https://chatgpt.com/#settings/DataControls', plugins: ['chatgpt'], watch: ['llm-chats/OpenAI/extracted'],
    how: 'Settings → Data controls → Export data; the link comes by email. Unzip into _raw/llm-chats/OpenAI/extracted/.' },
  { id: 'claude', name: 'Claude.ai', by: 'request', every: 60, arrives: 1, url: 'https://claude.ai/settings/data-privacy-controls', plugins: ['claude'], watch: ['llm-chats/Claude/extracted'],
    how: 'Settings → Privacy → Export data; the link comes by email. Unzip into _raw/llm-chats/Claude/extracted/.' },
  { id: 'grok-app', name: 'Grok app', by: 'request', every: 180, arrives: 2, plugins: ['grok-app'], watch: ['Grok/extracted'],
    how: 'Your xAI account page → Download account data. Unzip into _raw/Grok/extracted/.' },
  { id: 'epic', name: 'Epic Games', by: 'request', every: 365, arrives: 3, url: 'https://www.epicgames.com/account/personal', plugins: ['epic'], watch: ['epic'], after: [node('parse-epic.js')],
    how: 'Account → General → Account information → Request. Unzip into _raw/epic/.' },
  { id: 'patreon', name: 'Patreon', by: 'request', every: 365, arrives: 3, plugins: ['patreon'], watch: ['Patreon/extracted'],
    how: 'Patreon\'s privacy portal → request a copy of your data. Unzip into _raw/Patreon/extracted/.' },
  { id: 'roam', name: 'Roam Research', by: 'request', every: 180, arrives: 0, plugins: ['roam'], watch: ['Roam Research/extracted'],
    how: '… menu → Export All → Markdown. Unzip into _raw/Roam Research/extracted/.' },
  { id: 'telegram', name: 'Telegram', by: 'device', every: 90, plugins: ['telegram'], watch: ['telegram/result.json'],
    how: 'Telegram Desktop → Settings → Advanced → Export Telegram data (JSON, with media) into _raw/telegram/.' },

  // ---- from a signed-in browser ----
  { id: 'steam', name: 'Steam (play history, purchases, achievements)', by: 'browser', every: 90, url: 'https://help.steampowered.com/en/accountdata', plugins: ['steam'], watch: ['steam/steam-community.json', 'steam/steam-accountdata.json'],
    how: 'Steam has no export: its account-data pages, purchase history and community profile are read from a signed-in browser into _raw/steam/.' },

  // ---- from a device ----
  { id: 'phone', name: 'Phone: texts and calls', by: 'device', every: 90, plugins: ['texts'], watchConfig: (c) => (c.devices.smsExports || []).slice(0, 1).map((x) => `${x.rel}/sms-ie/messages.ndjson`),
    how: 'SMS Import / Export on the phone, or node scripts/export-android-adb.js over USB, into the newest folder in config.devices.smsExports.' },
];

// ---- the list for this archive: the kit's, changed and added to by config.upkeep.exports ----
function exportsList() {
  const mine = (config.upkeep || {}).exports || {};
  const out = EXPORTS.map((e) => ({ ...e, ...(mine[e.id] || {}) }));
  for (const [id, e] of Object.entries(mine)) if (!EXPORTS.some((x) => x.id === id)) out.push({ by: 'request', every: null, plugins: [], watch: [], ...e, id, name: e.name || id });
  return out;
}

// ---- what the owner has done: meta/upkeep.json ----
const STATE = path.join(MAIN, 'meta', 'upkeep.json');
function loadState() {
  try { const s = JSON.parse(fs.readFileSync(STATE, 'utf8')); return { exports: s.exports || {}, tasks: s.tasks || [] }; } catch { return { exports: {}, tasks: [] }; }
}
function saveState(s) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  const tmp = `${STATE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  fs.renameSync(tmp, STATE);
}

// ---- what the last runs did: .souldox-index/upkeep-runs.json ----
const RUNS = path.join(INDEX, 'upkeep-runs.json');
function loadRuns() { try { return JSON.parse(fs.readFileSync(RUNS, 'utf8')); } catch { return { jobs: {}, last: null }; } }
function saveRuns(r) { fs.mkdirSync(INDEX, { recursive: true }); fs.writeFileSync(RUNS, JSON.stringify(r, null, 2)); }

// The day an export was last fetched: the newest date among its watched files, or a watched folder and what's
// directly in it. null when none of them is there.
function fetchedDay(e) {
  const paths = [...(e.watch || []), ...(e.watchConfig ? e.watchConfig(config) : [])];
  let newest = 0;
  for (const rel of paths) {
    const full = path.join(RAW, rel);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    newest = Math.max(newest, st.mtimeMs);
    if (st.isDirectory()) {
      try { for (const n of fs.readdirSync(full).slice(0, 5000)) { try { newest = Math.max(newest, fs.statSync(path.join(full, n)).mtimeMs); } catch { /* gone */ } } } catch { /* unreadable */ }
    }
  }
  return newest ? new Date(newest).toISOString().slice(0, 10) : null;
}

// The citation keys (lib/rollup-rules.js) of the day lines an export's plugins write
let pluginFolders = null;
function keysOf(e) {
  if (!pluginFolders) {
    pluginFolders = new Map();
    try {
      const { findPlugins, context } = require('./plugins');
      const ctx = context();
      for (const p of findPlugins().values()) pluginFolders.set(p.id, { name: p.name || p.id, folders: [].concat(typeof p.folder === 'function' ? p.folder(ctx) : p.folder || []).filter(Boolean) });
    } catch { /* a plugin that won't load: no keys */ }
  }
  const keys = new Set(e.keys || []);
  for (const id of e.plugins || []) for (const f of (pluginFolders.get(id) || { folders: [] }).folders) keys.add(sourceKey(`_raw/${String(f).replace(/\\/g, '/')}/`));
  return keys;
}
const pluginName = (id) => { keysOf({}); return (pluginFolders.get(id) || {}).name || id; };

// Citation key -> the last day (not after today) with a line from it, from the store's index of the days
const throughBySource = () => require('./store').lastDayBySource(today());

const env = (() => {
  let cache = null;
  return () => {
    if (cache) return cache;
    cache = { ...process.env };
    for (const dir of [MAIN, DATA]) { try { for (const l of fs.readFileSync(path.join(dir, '.env'), 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/); if (m && !cache[m[1]]) cache[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2'); } } catch { /* no .env */ } }   // a value may be written in quotes
    return cache;
  };
})();
const configAt = (dotted) => dotted.split('.').reduce((o, k) => (o == null ? o : o[k]), config);

// What a script job still lacks before it can run, or null
function missing(e) {
  if (e.windows && process.platform !== 'win32') return 'runs on Windows only';
  const keys = (e.needs || []).filter((k) => !env()[k]);
  if (keys.length) return `needs ${keys.join(' and ')} in .env`;
  if (e.needsConfig && ![].concat(configAt(e.needsConfig) || []).length) return `needs ${e.needsConfig} in soul-dox.config.js`;
  return null;
}

// ['node', 'scripts/x.js', '--flag'] as a line to paste in a shell opened in the data repo
const kitPath = KIT.split(path.sep).join('/');
const pasteable = ([kind, script, ...rest]) => [kind, /\s/.test(kitPath) ? `"${kitPath}/${script}"` : `${kitPath}/${script}`, ...rest].join(' ');

// -> { today, exports: [...], tasks: [...] }. `through` is a map from throughBySource() (or the viewer's index);
// without it the "data through" dates are left out.
function status({ through = null } = {}) {
  const state = loadState(), runs = loadRuns(), now = today();
  const exports = exportsList().map((e) => {
    const mine = state.exports[e.id] || {};
    const lastRun = runs.jobs[e.id] || null;
    // A script job was last fetched when it last ran well, whatever its files' dates say: one that finds nothing
    // new, or writes into a subfolder, leaves the watched dates alone, and would come up due at every run.
    const ranDay = e.by === 'script' && lastRun && lastRun.ok ? String(lastRun.at).slice(0, 10) : null;
    const fetched = [fetchedDay(e), ranDay].filter(Boolean).sort().pop() || null;
    const keys = [...keysOf(e)];
    const thru = through ? keys.map((k) => through[k]).filter(Boolean).sort().pop() || null : null;
    const requested = mine.requested && (!fetched || fetched < mine.requested) ? mine.requested : null;
    const dueOn = e.every && fetched ? addDays(fetched, e.every) : null;
    // a remote job that failed: once more the next day, and after a second failure not before a full interval
    const retryOn = e.by === 'script' && e.remote && lastRun && !lastRun.ok
      ? addDays(String(lastRun.at).slice(0, 10), (lastRun.fails || 1) < 2 ? 1 : Math.max(1, e.every || 1)) : null;
    const lacks = e.by === 'script' ? missing(e) : null;
    let st;
    if (e.off || mine.off) st = 'off';   // e.off: switched off in the config, which only the config can undo
    // snoozing comes first, so a job known to be broken for now (an account in trouble) can be left alone a while
    else if (mine.snoozed && mine.snoozed > now) st = 'snoozed';
    else if (lacks) st = 'blocked';
    else if (e.by === 'script' && lastRun && !lastRun.ok) st = 'failed';
    else if (requested) st = 'waiting';
    else if (!fetched) st = e.by === 'script' ? 'due' : 'never';
    else if (!e.every) st = 'ok';
    else st = dueOn <= now ? 'due' : 'ok';
    return {
      id: e.id, name: e.name, by: e.by, every: e.every || null, status: st, dueOn, fetched, through: thru,
      remote: Boolean(e.remote), retryOn: st === 'failed' ? retryOn : null,
      requested, waited: requested ? daysBetween(requested, now) : null, arrives: e.arrives ?? null,
      overdue: st === 'due' && dueOn ? daysBetween(dueOn, now) : null,
      snoozed: mine.snoozed && mine.snoozed > now ? mine.snoozed : null, note: mine.note || '', offInConfig: Boolean(e.off),
      how: e.how || '', url: e.url || null, blocked: lacks, sources: (e.plugins || []).map(pluginName),
      // once it's in _raw/: any step that reads a large export first, then the day lines
      then: e.by === 'script' ? [] : [...(e.after || []), node('run-source.js', '--all')].map(pasteable),
      lastRun,
    };
  });
  const tasks = state.tasks.map((t) => ({ ...t, status: t.due && t.due <= now ? 'due' : 'ok', overdue: t.due && t.due <= now ? daysBetween(t.due, now) : null }));
  return { today: now, exports, tasks, lastRun: runs.last || null };
}

// What the owner does to an export: requested (the export has been asked for), arrived (it's in _raw/ now),
// snooze (days), unsnooze, off, on, note (text)
function act(id, action, { days = 14, note = '' } = {}) {
  if (!exportsList().some((e) => e.id === id)) throw new Error(`no export "${id}"`);
  const state = loadState(), mine = (state.exports[id] ||= {}), now = today();
  if (action === 'requested') { mine.requested = now; delete mine.snoozed; }
  else if (action === 'arrived') delete mine.requested;
  else if (action === 'snooze') mine.snoozed = addDays(now, Math.max(1, Math.min(730, Number(days) || 14)));
  else if (action === 'unsnooze') delete mine.snoozed;
  else if (action === 'off') mine.off = true;
  else if (action === 'on') delete mine.off;
  else if (action === 'note') { if (String(note).trim()) mine.note = String(note).trim().slice(0, 500); else delete mine.note; }
  else throw new Error(`unknown action "${action}"`);
  if (!Object.keys(mine).length) delete state.exports[id];
  saveState(state);
}

// The owner's own reminders: add { title, every?, due? }, done (a repeating one moves on by `every` days, a single
// one is removed), edit, remove
function task(action, { id, title, every, due } = {}) {
  const state = loadState(), now = today();
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const days = (n) => (Number(n) > 0 ? Math.min(3650, Math.round(Number(n))) : null);
  const date = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null);
  if (action === 'add') {
    if (!clean(title)) throw new Error('a reminder needs a title');
    const t = { id: `t${Date.now().toString(36)}`, title: clean(title), every: days(every), due: date(due) || now, created: now };
    state.tasks.push(t);
    saveState(state);
    return t;
  }
  const t = state.tasks.find((x) => x.id === id);
  if (!t) throw new Error(`no reminder "${id}"`);
  if (action === 'done') {
    t.done = now;
    if (t.every) t.due = addDays(now, t.every); else state.tasks = state.tasks.filter((x) => x !== t);
  } else if (action === 'remove') state.tasks = state.tasks.filter((x) => x !== t);
  else if (action === 'edit') {
    if (title !== undefined && clean(title)) t.title = clean(title);
    if (every !== undefined) t.every = days(every);
    if (due !== undefined && date(due)) t.due = date(due);
  } else throw new Error(`unknown action "${action}"`);
  saveState(state);
  return t;
}

module.exports = { exportsList, status, act, task, throughBySource, loadRuns, saveRuns, missing, env, today, STATE, RUNS, KIT };
