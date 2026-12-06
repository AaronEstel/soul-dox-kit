// soul-dox.config.js — personal settings for soul-dox-kit. It lives at the root of your data repo (the private
// archive), never in the kit. Every key is optional; anything left out uses the default in scripts/lib/config.js.
// This file is JavaScript, so regexes, comments and Date.UTC(...) work.

module.exports = {
  // ── You ────────────────────────────────────────────────────────────────────────────────────
  owner: {
    name: 'Jane',                      // how you appear in timeline lines ("Texts to Jane", "Jane replied")
    displayNames: ['Jane Doe'],        // how Facebook, Messenger and Instagram print your name
    emails: ['jane@example.com'],      // your own addresses (Google Chat, calendars)
    handles: {
      discord: ['janedoe'],            // your Discord username(s), to tell your messages from others'
      deviantart: 'JaneDoe',           // DeviantArt username (fetch-deviantart*.js, parse-deviantart.js)
      twitter: ['JaneDoe'],            // your main Twitter/X handle(s)
      twitterAlts: ['jane_alt'],       // alt accounts, kept apart from the main one
    },
  },

  // Wall-clock zone for exports that give local times without an offset (Google My Activity, Steam, Xbox,
  // browser history) and for source-dump.js's display. An IANA name.
  timezone: 'America/Chicago',
  // Where you lived elsewhere: source-dump shows each date on the clock you lived by then.
  // timezones: [{ from: '2015-01-01', zone: 'America/Los_Angeles' }, { from: '2019-06-01', zone: 'America/Chicago' }],

  // ── Identifier masking (scripts/lib/pii.js) ──────────────────────────────────────────────────
  pii: {
    // Known addresses become labels instead of "[email]"
    knownEmails: {
      'jane@example.com': "[Jane's email]",
      'sam@example.com': "[Sam's email]",
    },
    // App usernames (Discord, TikTok, Instagram...) of people in the archive -> their names
    knownHandles: {
      samthegreat: 'Sam',
    },
    // "(handle)" labels whose bare word is too common to replace everywhere
    parenHandles: { '(sunny)': '(Sam)' },
    // Extra mail domains whose addresses belong to people, as regex source (a university's mail host)
    personalMailDomains: ['mail\\.example-university'],
    // Towns near you, as regex source: "1234 elm springfield" in a search loses its house number
    localPlaces: ['springfield', 'shelbyville'],
    // Your and your family's streets, which turn up without a suffix ("1234 maple"): regex source
    streetNames: ['maple', 'evergreen'],
    // Literal fixes applied first: [regex, replacement]
    replacements: [
      [/\b742 Evergreen Management\b/g, 'the landlord'],
    ],
  },

  // ── Former names (scripts/redact-deadname.js) ──────────────────────────────────────────────────
  // For people who have rejected a former name. Keep these only here, in your private repo.
  formerNames: {
    keep: [/Oldname Famousperson/g],          // other people who share the name; left alone
    variants: [                               // longest first: [regex, replacement]
      [/Oldname Surname/g, 'Newname'],
      [/Oldnames\b/g, "Newname's"],
      [/Oldname/g, 'Newname'],
    ],
    others: [
      // a first name others share: replaced only on lines that also match `context` (no g flag on context)
      { now: 'Robin', full: [[/\bOldfirst Lastname\b/g, 'Robin Lastname']], bare: /\bOldfirst\b/g, context: /Lastname/ },
    ],
  },

  // ── Devices (folders under _raw/) ─────────────────────────────────────────────────────────────
  devices: {
    // Android phones exported with SMS Import/Export (on the phone, or export-android-adb.js), newest first.
    // `since` skips everything before a handover, for a phone someone else used first.
    smsExports: [
      { rel: 'old-devices/pixel-7' },
      { rel: 'old-devices/galaxy-s9', since: Date.UTC(2019, 5, 1) },
    ],
    // Phones with an installed-apps list (apps-YYYY-MM-DD.json, see parse-phone-apps.js): folder -> label
    appLists: { 'pixel-7': 'the Pixel' },
    // Extra package -> name mappings for parse-phone-apps.js
    appNames: { 'com.example.bank': 'My Bank' },
    // Phones whose Download folder was copied (parse-phone-downloads.js), oldest first
    downloads: [{ dir: 'pixel-7', label: 'the Pixel', sub: 'Download' }],
    // An LG feature phone's own text export (parse-lg-sms.js)
    lgSms: 'old-devices/lg-phone',
    // An old Android phone's unpacked `adb backup` (parse-adb-backup.js)
    adbBackup: { dir: 'old-devices/old-android', short: 'old Android', contactDirs: ['old-devices/pixel-7'] },
  },

  // ── One-off sources ──────────────────────────────────────────────────────────────────────────
  // Old journal files extracted to text (scripts/lib/old-journals.js)
  journals: {
    dir: 'old-drive/text/Journal',            // the .txt files under _raw
    src: 'old-drive/Journal',                 // what to cite
    running: 'Journal.rtf',                   // one file with dated entries ("7-29-09")
    dateFixes: { '7-31-08': '2009-07-31' },   // headers that are wrong
    undated: [],                              // [{ after, startsWith: /re/, minBlankLines, date, title }]
    single: [['Letter.docx', '2009-12-11', 'Letter (file saved)']],
  },
  // Folders of old documents (.doc, .docx, .rtf, .odt, .pdf, .txt) under _raw: parse-documents.js puts each
  // one on the day it was created and the day it was last saved, with its dated comments and tracked changes,
  // and source-dump.js prints their text (files the journals reader covers are left to it)
  // An entry may add `skip` (a regular expression on paths inside the folder, for files to leave out) and
  // `quiet: true` (no "Document saved" lines: for a folder another source lists day by day, as Google Drive's)
  documents: [{ dir: 'old-drive/Documents' }],
  // documents: [..., { dir: 'google/extracted/Takeout/Drive', skip: '\\.pdf$|^Pics/', quiet: true }],
  // An older Facebook download in HTML (2018–2019), for what friends wrote on your timeline and pages you liked,
  // which later downloads drop: its folder under _raw and the time zone its dates were written in
  // facebookOld: [{ dir: 'old-laptop/facebook-yourname', zone: 'America/Los_Angeles' }],
  // Voice-recording folders (scripts/parse-recordings.js): a line per recording with its transcript
  recordings: [{ dir: 'old-devices/pixel-6/Recorder', label: 'the Pixel' }],
  // Blogs saved from the Wayback Machine (scripts/lib/old-blogs.js)
  blogs: [{ name: 'My Old Blog', dir: 'old-blog', base: 'http://example.com/blog/' }],

  reddit: { accounts: [{ dir: 'janedoe', handle: 'u/janedoe' }] },       // folders under _raw/reddit
  claude: { skipBefore: null },                // ISO date: skip Claude conversations before it
  steam: { shortNames: { 'sam-smith': 'Sam' } },  // dossier slug -> the short name used in gift lines
  patreon: { creatorsByDate: {} },             // pledges the export leaves unnamed: { 'YYYY-MM-DD': { name, work } }
  spotify: { musicCutoff: null },              // first day not covered by the extended streaming history
  calendar: { quietNames: ['jane@example.com'] }, // calendars whose name isn't repeated on each line
  orbit: { ignore: ['Acme Pharmacy'] },          // contacts that aren't people, left off the viewer's Orbit page
  photos: {                                      // the photos source and the viewer's photo pages (Immich)
    savedAlbums: ['Memes', /^art refs/i],        // albums of saved pictures, not camera photos (names or regexes)
    albumSpans: { 'Old phone (2015–2017)': ['2014-09-29', '2017-12-31'] },   // a device album's real dates
    aiPaths: ['/mnt/generated/'],                // where an external library of generated pictures is mounted
    libraryPaths: ['/mnt/collections/'],         // …and of other collections that aren't the owner's photos
    deviantart: false,                           // true: the viewer offers "Post to DA" (immich_deviantart.py)
  },
  // What is shown around each day besides your own records (lib/context.js): the weather where you lived, holidays,
  // the moon and sky, the news. places: your homes in order (a town's coordinates, two decimals: the weather is a
  // grid some kilometres across), and stays away, which have a `to`. birth: for birth-chart transits (leave it out
  // for none; without a time the chart is cast for noon). units: 'us' or 'metric'. dates: yearly days of your own.
  // Then `node scripts/fetch-context.js` fetches the weather (Open-Meteo) and news (Wikipedia).
  context: {
    units: 'metric',
    places: [
      { from: '1990-05-01', name: 'Springfield, Illinois', lat: 39.8, lon: -89.65 },
      { from: '2012-08-20', name: 'Leeds, England', lat: 53.8, lon: -1.55 },
      { from: '2019-07-04', to: '2019-07-18', name: 'Lisbon', lat: 38.72, lon: -9.14 },
    ],
    birth: { date: '1990-05-01', time: '14:30', utcOffset: -5 },
    dates: [{ on: '09-26', name: 'Petrov Day', from: 2016 }],
  },
  rollup: { firstYear: 2004 },                  // rollup-status.js leaves out earlier years (stray or misdated day files)
  viewer: {
    notNames: ['Eve', 'Grace'],                  // first names that are also words or public figures' names
    user: 'jane',                                // your login in the viewer: your reading and comments there become day lines
  },
  backup: {                                      // scripts/backup-raw.js: a copy of _raw/ somewhere else, through rclone
    remote: 'gdrive:archive-backup',             // an rclone remote and folder (rclone config sets the remote up)
    exclude: ['/google/extracted/**'],           // not copied (a Takeout holds your Drive: don't copy it back into Drive)
    also: [{ from: 'E:/more-exports', to: 'more' }],   // other folders to mirror beside it
  },
  upkeep: {                                      // the exports to keep current (scripts/upkeep.js, the viewer's Upkeep page)
    exports: {
      spotify: { every: 365 },                   // change how often one is due (days)
      tiktok: { off: true },                     // or stop tracking it
      bank: { name: 'Bank statements', every: 30, by: 'request', how: 'Download last month\'s PDF into _raw/bank/', watch: ['bank'] },   // or add your own
    },
  },
  captionHost: 'localhost',                    // where scripts/caption_service.py runs
};
