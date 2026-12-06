// Personal settings for the archive, read from soul-dox.config.js in the data repo (found by lib/paths.js).
// Everything that names the archive's owner, the people around them, their devices, handles, streets or
// former names lives there, so the kit itself holds nothing personal. The defaults below make every option
// optional; templates/soul-dox.config.example.js documents each one.
const fs = require('fs');
const path = require('path');
const { DATA, CONFIG_FILE } = require('./paths');

const DEFAULTS = {
  owner: {
    name: 'Me',          // how the owner appears in timeline lines ("Texts to Me", "Me replied")
    displayNames: [],    // how platforms print the owner's name (Facebook, Messenger, Instagram): ['Jane Doe']
    emails: [],          // the owner's own addresses (Google Chat, calendars)
    handles: {},         // usernames per platform, e.g. { discord: ['janedoe'], deviantart: 'JaneDoe', twitter: ['JaneDoe'], twitterAlts: ['jane_alt'] }
  },
  // Wall-clock zone for exports that give local times without an offset, and for source-dump's display.
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  // Moves for source-dump's display (lib/local-time.js): [{ from: 'YYYY-MM-DD', zone: 'America/Los_Angeles' }],
  // each zone in force from that day until the next entry; before the first, timezone applies.
  timezones: [],
  // Extra rules for lib/pii.js (see the template for each field).
  pii: {
    knownEmails: {},          // address -> label, e.g. { 'jane@example.com': "[Jane's email]" }
    knownHandles: {},         // app username -> the person's name
    parenHandles: {},         // "(handle)" -> "(Name)" where the bare word is too common to mask everywhere
    personalMailDomains: [],  // extra domains whose addresses belong to people (a university's mail host)
    localPlaces: [],          // nearby city names: "123 elm springfield" in searches loses its house number
    streetNames: [],          // the owner's and family's streets, which turn up without a suffix
    replacements: [],         // [regex, replacement] pairs applied first (a landlord that mails as its address)
  },
  // Former names (deadnames) to replace everywhere; see scripts/redact-deadname.js.
  formerNames: {
    keep: [],       // regexes for other people who share the name, left untouched
    variants: [],   // [regex, replacement] pairs for the owner's partner/friend's former name
    others: [],     // { now, full: [[regex, replacement]], bare: regex, context: regex }
  },
  // Phones and their exports under _raw/ (see the device scripts).
  devices: {
    smsExports: [],     // SMS Import/Export folders: [{ rel: 'old-devices/pixel-6', since?: msUTC }]
    appLists: {},       // folder -> label for parse-phone-apps.js: { 'pixel-6': 'the Pixel' }
    appNames: {},       // package -> display name, added to parse-phone-apps.js's common ones
    downloads: [],      // parse-phone-downloads.js: [{ dir, label, sub }]
    lgSms: null,        // LG feature-phone text export folder, e.g. 'old-devices/lg-phone'
    adbBackup: null,    // parse-adb-backup.js: { dir, short, contactDirs: [...] }
  },
  journals: null,       // lib/old-journals.js settings (files, dateFixes, undated entries)
  documents: [],       // folders of old documents (lib/documents.js): [{ dir: 'old-drive/Documents' }]
  recordings: [],      // voice-recording folders for parse-recordings.js: [{ dir, label, match? }]
  genetics: [],        // annotate-genome.js: [{ name, raw: 'dna/<folder>/genome.txt', out: 'genetics' }]
  blogs: [],            // lib/old-blogs.js: [{ name, dir, base }] for blogs saved from the Wayback Machine
  reddit: { accounts: [] },        // [{ dir, handle }]
  claude: { skipBefore: null },    // ISO date: Claude conversations before it are skipped (ingested by hand)
  steam: { shortNames: {} },       // dossier slug -> the short name used in gift lines
  // expressionServers: server ids whose soundboard, emojis and stickers fetch-discord-expressions.js saves;
  // voiceLog: where discord_voice_bot.py writes its log ({ ssh: 'user@host', key, dir }), for fetch-discord-voice-log.js
  // voiceChatServers: server ids whose voice channels' text chats refresh-discord-voice-chats.js keeps current
  discord: { expressionServers: [], voiceLog: null, voiceChatServers: [] },
  patreon: { creatorsByDate: {} }, // 'YYYY-MM-DD' -> { name, work } for pledges the export leaves unnamed
  spotify: { musicCutoff: null },  // last day the extended streaming history covers
  calendar: { quietNames: [] },    // calendar names not shown in brackets on calendar lines
  orbit: { ignore: [] },           // contacts that aren't people (a bot, a gate intercom, a shop), left off the Orbit page
  // What lib/context.js shows around a day (weather, holidays, sky, news): places are the owner's homes in order,
  // [{ from: 'YYYY-MM-DD', name, lat, lon }], and stays away, the same with a `to`; birth: { date, time?, utcOffset }
  // for birth-chart transits; units: 'us' or 'metric'; dates: [{ on: 'MM-DD', name, from?, to? }] yearly days of the
  // owner's own; holidays: false leaves the built-in ones out
  context: { places: [], birth: null, units: 'us', dates: [], holidays: true },
  rollup: { firstYear: null },     // rollup-status.js leaves out years before it (stray or misdated day files)
  // notNames: first names that are also common words or shared by public figures; user: the owner's login in the
  // viewer, whose reading and comments become day lines (sources/viewer.js; default: the one matching owner.name)
  viewer: { notNames: [], user: null },
  // upkeep.exports changes the kit's list of exports to keep current (scripts/lib/upkeep.js), by id:
  // { spotify: { every: 365 }, tiktok: { off: true }, bank: { name: 'Bank statements', every: 30, how: '…' } }
  upkeep: { exports: {} },
  // backup: where scripts/backup-raw.js mirrors _raw/ with rclone: remote ('gdrive:archive-backup'), exclude (rclone
  // filter patterns relative to _raw/), also ([{ from, to }] other folders to mirror), rclone (its path, if not on PATH)
  backup: { remote: null, exclude: [], also: [], rclone: 'rclone' },
  // photos: savedAlbums are Immich albums of saved pictures (art, memes), not camera photos (names or regexes);
  // albumSpans gives a device album's real dates where its name's years are rough: { name: ['YYYY-MM-DD', 'YYYY-MM-DD'] }
  // aiPaths and libraryPaths: where Immich external libraries of generated pictures and of other collections are
  // mounted (path prefixes), so the viewer can tell them from camera photos; deviantart: show "Post to DA" in the
  // viewer (needs immich_deviantart.py running beside Immich)
  // clocks: cameras whose clock was wrong, [{ device: 'part of the make and model', hours: -12, from?, to? }]
  photos: { savedAlbums: [], albumSpans: {}, clocks: [], aiPaths: [], libraryPaths: [], deviantart: false },
  captionHost: 'localhost',
};

function isPlain(v) { return v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof RegExp) && Object.getPrototypeOf(v) === Object.prototype; }
function merge(base, over) {
  if (!isPlain(base) || !isPlain(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? merge(base[k], v) : v;
  return out;
}

const file = path.join(DATA, CONFIG_FILE);
const user = fs.existsSync(file) ? require(file) : {};
module.exports = merge(DEFAULTS, user);
module.exports.FILE = fs.existsSync(file) ? file : null;
