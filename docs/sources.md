# Sources

Every export the kit can read: how to get it, where to unpack it under your data repo's `_raw/`, and which script
reads it. Run the scripts from your data repo (`node <kit>/scripts/<script>.js`). A script reads the export into
the archive's store, and the source's timeline lines are generated from there when a day is read
([architecture.md](architecture.md)); running one again after a fresh export says what's new. A newer export
can go in the older one's place: what it no longer has is kept (`_raw/kept/`; architecture.md, "Kept records").
Exports take
anywhere from minutes to a few weeks to arrive, so request everything early, and keep a row per source in
`meta/sources.md`.

Platforms change their export formats. When a parser chokes on a new layout, the fix usually belongs in the parser
(and it's worth upstreaming to the kit). For a source that isn't listed, write a plugin
([plugins.md](plugins.md)); `node <kit>/scripts/run-source.js` lists the ones it has and which exports it found.

**All at once:** `node <kit>/scripts/run-source.js --all` runs every source whose export is in place, and can be
run again whenever another one arrives. The script named in each row runs that source alone. Six of them (Gmail, Epic, Bluesky, Discord's games, Claude
Code, photos) first save a small file from a large or encoded export, so run those by name after each new export;
`--all` reads what they saved.

Steam and Xbox between browser saves: with their keys in `.env`, upkeep runs `fetch-steam-api.js` and `fetch-openxbl.js --refresh` daily. Each keeps the games' running totals of play time, so a day's play per game is the difference ("Steam play", "Xbox play" lines), and picks up new achievements (Steam's only when the profile's game details are public).

Telegram between exports: `fetch-telegram.js` (its header says how to set it up) adds the messages since the export to `_raw/telegram/api/result.json` in the export's own shape, through Telegram's API.

Discord between data packages (which hold only your own messages): `snapshot-discord-cache.js` reads what the Discord app cached on this computer, and a bot (`discord_voice_bot.py`, with the Message Content intent) logs the servers it is invited to. Both write `_raw/discord/extra/*.jsonl`, which the Discord readers merge into the full logs. Nothing here uses your own Discord login.

Phone Link: when an Android phone is linked to this computer, `snapshot-phone-link.js` reads Phone Link's own databases daily: the phone's recent texts, both directions, into `_raw/old-devices/phone-link/` in the shape of a phone export (list it in `devices.smsExports`), and the notifications of the phone apps named in `notifications.phonePackages`.

Notifications: `snapshot-notifications.js` saves the notifications Windows holds (its own and, through Phone Link, the phone's) for the apps named in `config.notifications.apps`, every minute when `install-upkeep.ps1 -Notifications` has set its task up. They are the incoming side of conversations, read as threads by `sources/notifications.js`.

Exports delivered to Drive: Google Takeout and Meta's Accounts Center can both export on a schedule to Google Drive. `pull-drive-exports.js` (daily in upkeep, `config.driveExports.remote`: an rclone remote with the `drive.readonly` scope) brings new ones down. A Takeout is unzipped over `_raw/google/extracted/`. Meta's scheduled exports hold only what is new since the last, in files named like the full download's, so they are kept apart in `_raw/meta-drive/` and the Facebook, Messenger and Instagram plugins read every tree (`lib/export-roots.js`). Choose JSON as Meta's format.

Spotify between exports: `fetch-spotify-recent.js` saves the Web API's "recently played" hourly (its header says how to set it up), and `sources/spotify-recent.js` makes day lines for the days no export covers yet.

To see what's due for a fresh export, and to fetch what needs no one: `node <kit>/scripts/upkeep.js` (see the
README's "Keeping it current"). The viewer's own activity is a source too (`viewer`), with nothing to request.

## Social and messaging

| Source | How to get it | Unpack to | Script | Notes |
|---|---|---|---|---|
| Facebook | Settings → Accounts Center → Your information and permissions → Download your information. Choose JSON, all time, high quality. | `_raw/facebook/extracted/` (the folder holding `your_facebook_activity/`) | `parse-facebook-posts.js`, `-comments`, `-events`, `-friends`, `-profile-updates`, `-messages` | Messenger threads become one stub per thread per day; the text is read later with `source-dump.js`. Facebook exports only your side of comment threads. |
| Photos (Immich) | Your Immich server, once photos are uploaded and captioned (`immich_enrich.py --captions`) | `_raw/immich/photos.jsonl`, written by the script | `parse-photos.js` | Your own camera roll: AI images, conversation media and training sets are left out. One `**Photos**` line a day (counts, named people, places, your albums); `source-dump.js` prints a dozen captions a day, `--all` every one. Re-run after uploading, captioning or naming faces; re-runs refresh a day's line and keep any summary a rollup wrote after it. In `soul-dox.config.js`, `photos.savedAlbums` names your albums of saved art and memes (counted as saved images) and `photos.albumSpans` gives a device album's real dates (`{ 'Old phone gallery': ['2014-09-29', '2017-12-31'] }`); photos dated before a device album's dates are labelled older pictures kept on it. |
| Messenger end-to-end encrypted chats | Messenger → Settings → Privacy & safety → End-to-end encrypted chats → Message storage → Download secure storage data | `_raw/facebook-e2ee/extracted/` | `parse-messenger-e2ee.js` | The regular Facebook download leaves these chats out. |
| Instagram | Accounts Center → Download your information → Instagram, JSON | `_raw/Instagram/extracted/` | `parse-instagram.js` | Posts, comments, likes, follows, DM stubs. |
| Twitter / X | Settings → Your account → Download an archive of your data | `_raw/twitter/<one folder per archive>/` | `parse-twitter.js`, `parse-grok.js` | Each account's handle comes from its `data/account.js`; list alts in `owner.handles.twitterAlts`. `fetch-twitter-context.js` fetches the tweets you replied to, which the archive leaves out. |
| Bluesky | Settings → Account → Export my data (a `repo.car`) | `_raw/bluesky/repo.car` | `parse-bluesky.js`, `resolve-bluesky-dids.js` | Needs `npm install` in the kit (`@ipld/car`, `cbor-x`). |
| Discord | User Settings → Data & Privacy → Request all of my data | `_raw/discord/extracted/` | `parse-discord.js`, `parse-discord-games.js` | The package holds only your own messages. For both sides of DMs, export them with DiscordChatExporter (`export-discord-media.js` explains the layout). |
| Telegram | Telegram Desktop → Settings → Advanced → Export Telegram data, "Machine-readable JSON" | `_raw/telegram/result.json` | `run-source.js telegram` (plugin `sources/telegram.js`) | |
| Reddit | reddit.com/settings/data-request | `_raw/reddit/<account>/` | `parse-reddit.js` | List each account in `reddit.accounts`. |
| TikTok | Settings → Account → Download your data, JSON | `_raw/tiktok/extracted/user_data_tiktok.json` | `parse-tiktok.js` | |
| Tumblr, Mastodon | Blog settings → Export / Preferences → Import and export | | | No parser yet. |

## Google

Request everything at takeout.google.com (choose .zip, 50 GB parts). Unzip all parts into
`_raw/google/extracted/` so the folders sit under `_raw/google/extracted/Takeout/`.

| Product | Script | Notes |
|---|---|---|
| My Activity (Search, Maps, YouTube likes, Play, Assistant…) | `parse-google-activity.js` | Choose the HTML format for My Activity. Times are your account's local time (`timezone` in the config). |
| Mail | `parse-gmail.js` | Subject, sender and date per message from the mbox; spam and trash skipped. Mail since the export: `fetch-gmail.js` reads it over IMAP, read-only, with an app password in `.env` (`GMAIL_USER`, `GMAIL_APP_PASSWORD`); upkeep runs it daily. |
| Calendar | `parse-google-calendar.js` | Between exports, `fetch-google-calendar.js` reads every calendar daily over CalDAV (read-only, the Gmail app password) into `_raw/google/calendar-live/`, which the plugin reads in place of the Takeout's copy. |
| Chat / Hangouts | `parse-google-chat.js` | |
| Keep | `parse-google-keep.js` | Long notes are copied to `memory/keep/`. |
| Drive | `parse-google-drive.js` | Documents by last-modified date; photos belong in a photo library instead. Between exports (or with Drive left out of the Takeout, where it is most of the size), `fetch-google-drive.js` lists Drive daily through a read-only rclone remote (`config.driveDocuments`) and saves each document modified since the Takeout's copy to `_raw/google/drive-live/files/`, with a row in `modified.jsonl` for every day it found one changed; list that folder in `documents` for the text. |
| Fit | `parse-google-fit.js` | Steps, activity and sleep sessions. |
| Maps Timeline | `run-source.js google-timeline` | Not in Takeout: it lives on the phone (Settings → Location → Location services → Timeline → Export Timeline data). Put `Timeline*.json` in `_raw/google/timeline/`, then `fetch-timeline-places.js` names the places visited (OpenStreetMap, home never looked up). One `**Location**` line for a day with places visited and distance by car, on foot and so on. |
| Voice | `parse-google-voice.js` | Calls, named through Google Contacts. |
| Maps (your places) | `parse-maps.js` | Saved places and reviews. |
| Play Store, Play Games, Play Movies | `parse-google-play.js`, `parse-google-games.js` | |
| YouTube | `parse-youtube.js` | Watch and search history. |
| Chrome | `parse-chrome.js` | Only what Chrome Sync kept. Snapshot local history too (below). |
| Photos | `extract-google-photos.js`, `build-google-photos-metadata.js`, `immich-*.js` | Photos go to a photo library (Immich), not the timeline. |

## Media, shopping and games

| Source | How to get it | Unpack to | Script |
|---|---|---|---|
| Spotify | spotify.com/account/privacy: request **Extended streaming history** (all plays) and **Account data** | `_raw/Spotify/extracted/Spotify Extended Streaming History/` and `_raw/Spotify/extracted_2/Spotify Account Data/` | `parse-spotify.js`, `parse-spotify-account.js` |
| Netflix | Account → Security → Download your personal information (every profile's viewing with times and durations, ratings, searches, My List); or Account → Profile → Viewing activity → Download all (one profile's titles and dates) | `_raw/netflix/extracted/` (the contents of the zip's numbered folder); `_raw/netflix/NetflixViewingHistory.csv` | `parse-netflix.js`. Other profiles get lines of their own (`Netflix (Kids)`); `netflix.skipProfiles` in the config leaves profiles out |
| Amazon (orders, Prime Video, Kindle, Audible, Alexa) | amazon.com/hz/privacy-central/data-requests/preview.html, "Request All Your Data" | `_raw/amazon/extracted/` (unzip every zip: Alexa's recordings and what they said are under `Additional Data/Alexa_*` in the larger ones) | `parse-amazon.js`, `parse-kindle.js`, `parse-alexa.js` (every request Alexa recorded, with whose voice it was) |
| Amazon: searches, product pages, watchlist, Audible, Prime Gaming | the same export as above | `_raw/amazon/extracted/` | `run-source.js amazon-activity` |
| Facebook, an older HTML download | a download from 2018–2019 kept on an old computer | any folder under `_raw/`, listed in `facebookOld` in the config with its time zone | `run-source.js facebook-old` (what friends wrote on your timeline; pages liked) |
| Signal | on the phone: Settings → Backups → On-device backups; copy the `SignalBackups` folder off it. The recovery key the app shows goes in `.env` as `SIGNAL_KEY` | `_raw/signal/` | `parse-signal.js` (opens the backup, saves the chats as `messages.json`, runs the plugin) |
| Snapchat | accounts.snapchat.com → My Data, with JSON files | `_raw/snapchat/extracted/` | `run-source.js snapchat` (snaps and chats by person, friends added, memories) |
| Spotify playlists, chats, searches | the account-data export above | `_raw/Spotify/extracted_2/` | `run-source.js spotify-library` |
| Discord: days in the app | the data package above | `_raw/discord/extracted/Activity/` | `parse-discord-activity.js` (app opens, servers and DMs looked at, reactions, servers joined) |
| Gemini conversations | Google Takeout → My Activity | `_raw/google/extracted/Takeout/My Activity/Gemini Apps/` | `run-source.js gemini` (full prompts and replies for reading and search; the day line comes from `google-activity`) |
| Nintendo | nintendo.com/privacy-request (sign in, fill in the access-request form; the zip comes some weeks later) | `_raw/nintendo/extracted/` | `run-source.js nintendo` (eShop purchases, each game's first and last play with total time, Switch friends, consoles, Switch Online memberships) |
| LinkedIn | linkedin.com → Settings → Data privacy → Get a copy of your data (the larger archive) | `_raw/LinkedIn/extracted/` | `run-source.js linkedin` (connections, endorsements, messages, job applications, posts, follows) |
| Beeminder | nothing to request: the Android app's cache in an old phone's adb backup (`devices.adbBackup` in the config) | `_raw/<phone>/extracted/apps/com.beeminder.beeminder/` | `run-source.js beeminder` (each day's datapoints by goal, with their comments) |
| Patreon | Settings → Privacy → Download your data | `_raw/Patreon/extracted/` | `parse-patreon.js` |
| Steam | No export: save store.steampowered.com/account/history, help.steampowered.com/en/accountdata and your community pages (see `sources/steam.js`), or use `fetch-steam-api.js` | `_raw/steam/` | `run-source.js steam` (plugin `sources/steam.js`) |
| Xbox | Microsoft's privacy export has no achievements; the script header describes pulling them from xbox.com. `fetch-openxbl.js` fills gaps. | `_raw/xbox/xbox-profile.json` | `parse-xbox.js` |
| Microsoft (Xbox and Windows app usage, Edge) | account.microsoft.com/privacy → Download your data | `_raw/microsoft/extracted/` | `parse-microsoft.js` |
| Epic Games (Fortnite, the Epic Games Store) | epicgames.com → Account → Download account information (an email link, then a code to open the PDF); arrives in a few days. Receipts come from the Gmail export | `_raw/epic/extracted/` (the unzipped PDFs) | `parse-epic.js` (account created, games first launched, linked accounts, Fortnite seasons; items claimed and bought from "Your Epic Games Receipt" emails). Needs `pdftotext` |
| Evernote | Evernote desktop app → select a notebook → File → Export Notes (.enex), one file per notebook | `_raw/evernote/*.enex` | `parse-evernote.js` (notes on the day begun and last edited; attachments written to `extracted/`); `transcribe-audio.py` transcribes voice memos locally with Whisper first |
| Voice messages and recordings | the exports above (Messenger, Discord, Telegram, Google Voice) and copied phones | wherever they are in `_raw/` | `transcribe-audio.py` (local Whisper; `--list` takes a file of paths) writes a transcript beside each; `source-dump.js` then shows voice messages as `[voice message: "…"]`; `parse-recordings.js` (config `recordings`) and `parse-google-voice.js` put recordings and voicemails on the timeline |
| Meta Quest | Accounts Center → Download your information → Meta Quest | `_raw/meta/extracted/` | `parse-meta-quest.js` |
| DeviantArt | The account data export, plus the API (`fetch-deviantart.js`) | `_raw/deviantart/` | `parse-deviantart.js` |

## AI chats and notes

| Source | How to get it | Unpack to | Script |
|---|---|---|---|
| ChatGPT | Settings → Data controls → Export data | `_raw/llm-chats/OpenAI/extracted/` | `parse-openai.js` |
| Claude (claude.ai) | Settings → Privacy → Export data | `_raw/llm-chats/Claude/extracted/` | `parse-claude.js` |
| Claude Code | The transcripts in `~/.claude/projects/` (raise `cleanupPeriodDays` so they aren't deleted) | copied to `_raw/claude-code/` by the script | `parse-claude-code.js` |
| Grok | Twitter/X archive (Grok chats), and the xAI app's own export | `_raw/twitter/`, `_raw/Grok/extracted/` | `parse-grok.js`, `parse-grok-app.js` |
| Roam Research | ⋯ → Export All → Markdown | `_raw/Roam Research/extracted/` | `parse-roam.js` |

## Devices

| Source | How to get it | Unpack to | Script |
|---|---|---|---|
| Android texts, calls and contacts | Install SMS Import/Export (F-Droid) and export, or over adb with `export-android-adb.js` (Android 11+). List each phone in `devices.smsExports`. | `_raw/old-devices/<phone>/` | `parse-android-sms.js`; `source-dump.js --only=texts` prints the messages |
| An old Android phone (4.x) | `adb backup` (see `parse-adb-backup.js`'s header), unpacked | `_raw/old-devices/<phone>/extracted/apps/` | `parse-adb-backup.js` (calls, browser, Reddit is fun) |
| GO SMS Pro backups | the app's local backup zip (`GOSMS/backup/localbr/`) | `_raw/old-devices/<phone>/` | `convert-gosms-backup.js`, then `parse-android-sms.js` |
| LG feature phones | the phone's own text export (`Text message_*.txt`) | `_raw/old-devices/<phone>/` | `parse-lg-sms.js` |
| Installed apps (install dates) | over adb: `pm list packages -3` and `dumpsys package` (see `parse-phone-apps.js`) | `_raw/old-devices/<phone>/apps-YYYY-MM-DD.json` | `parse-phone-apps.js` |
| A phone's Download folder | copy it (adb pull, or MTP) keeping modified times | `_raw/old-devices/<phone>/Download/` | `parse-phone-downloads.js` |
| Browser history | `snapshot-browser-history.ps1` copies every local browser's history; schedule it every few weeks, since browsers keep ~90 days | `_raw/browser-history/<device>-<date>/` | `parse-browser-history.js` |
| Memory cards and USB disks | `image-sd-card.ps1` (a sector copy, read-only) or a plain file copy; `recover-fat32.js` for damaged cards | `_raw/old-devices/sd-cards/` | |
| Old journals and blogs | text extracted from old drives; blogs saved from the Wayback Machine | as `journals` / `blogs` in the config say | `source-dump.js` (journals), `parse-old-blogs.js` |
| Old documents | Word (.doc, .docx), RTF, OpenDocument, PDF and text files copied from old computers and drives | any folder under `_raw/`, listed in `documents` in the config | `parse-documents.js` (the days each was begun and last saved, dated comments and tracked changes), `source-dump.js` (full text). PDFs need poppler's `pdftotext`/`pdfinfo` on the PATH (Git for Windows has them) |

## After any parse

```
node <kit>/scripts/rollup-status.js        # what's missing or stale
```
Generated lines are masked as they are made. `redact-deadname.js` and `redact-pii.js` go over what the day files
hold: run them after writing into those by hand.
