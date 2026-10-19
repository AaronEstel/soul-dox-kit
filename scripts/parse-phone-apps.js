#!/usr/bin/env node
// Add app installs from a phone's installed-apps list to the daily timeline. The lists are captured over
// adb (`pm list packages -3` plus `dumpsys package`) into _raw/old-devices/<phone>/apps-YYYY-MM-DD.json as
// {device, captured, apps: [{package, version, firstInstall, lastUpdate, installer}]}, with times in the
// phone's local time (parsed as this computer's local time, so run it in the phones' time zone).
//
// Only apps still installed when the list was taken show up, each on the day it was FIRST installed. The
// day dozens of apps arrive at once is the phone's setup (restored from the previous phone), and so is the
// earliest day on the list; other days list the apps by name. Packages missing from the names (carrier folders, system components)
// are left out; preinstalled apps carry a placeholder 2008/2009 date and are skipped.
//
// Usage: node scripts/parse-phone-apps.js [--dry]

const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const { insertDaily, findRaw } = require('./lib/daily-insert');

// Phones with an apps-YYYY-MM-DD.json list: { '<folder under _raw/old-devices>': 'the Pixel' } (config.devices.appLists).
const PHONES = config.devices.appLists;
// Package -> display name. Common apps are named here; config.devices.appNames adds or overrides the rest.
const NAMES = {
  'com.facebook.katana': 'Facebook', 'com.facebook.orca': 'Messenger', 'com.instagram.android': 'Instagram', 'com.zhiliaoapp.musically': 'TikTok',
  'com.twitter.android': 'Twitter', 'com.snapchat.android': 'Snapchat', 'com.pinterest': 'Pinterest', 'com.discord': 'Discord', 'com.Slack': 'Slack',
  'com.spotify.music': 'Spotify', 'com.netflix.mediaclient': 'Netflix', 'com.hulu.plus': 'Hulu', 'com.amazon.avod.thirdpartyclient': 'Prime Video',
  'com.amazon.mShop.android.shopping': 'Amazon Shopping', 'com.amazon.kindle': 'Kindle', 'com.amazon.dee.app': 'Alexa', 'com.ebay.mobile': 'eBay', 'com.etsy.android': 'Etsy',
  'com.ubercab': 'Uber', 'me.lyft.android': 'Lyft', 'us.zoom.videomeetings': 'Zoom', 'com.microsoft.office.outlook': 'Outlook', 'com.microsoft.bing': 'Bing',
  'com.google.android.apps.docs.editors.docs': 'Google Docs', 'com.google.android.apps.docs.editors.sheets': 'Google Sheets', 'com.google.android.apps.docs.editors.slides': 'Google Slides',
  'com.google.android.apps.fitness': 'Google Fit', 'com.google.android.apps.chromecast.app': 'Google Home', 'com.google.android.apps.googlevoice': 'Google Voice',
  'com.google.android.apps.magazines': 'Google News', 'com.google.android.apps.podcasts': 'Google Podcasts', 'com.google.android.apps.bard': 'Gemini',
  'com.brave.browser': 'Brave', 'org.mozilla.firefox': 'Firefox', 'org.telegram.messenger': 'Telegram', 'org.thoughtcrime.securesms': 'Signal', 'com.whatsapp': 'WhatsApp',
  'com.reddit.frontpage': 'Reddit', 'com.andrewshu.android.reddit': 'Reddit is fun', 'com.patreon.android': 'Patreon', 'com.deviantart.android.damobile': 'DeviantArt',
  'com.valvesoftware.android.steam.community': 'Steam', 'com.openai.chatgpt': 'ChatGPT', 'com.anthropic.claude': 'Claude', 'ai.x.grok': 'Grok',
  'com.paypal.android.p2pmobile': 'PayPal', 'com.venmo': 'Venmo', 'com.squareup.cash': 'Cash App', 'com.trello': 'Trello', 'org.wikipedia': 'Wikipedia',
  'com.ichi2.anki': 'AnkiDroid', 'com.github.tmo1.sms_ie': 'SMS Import/Export', 'com.jb.gosms': 'GO SMS Pro', 'com.beeminder.beeminder': 'Beeminder',
  ...config.devices.appNames,
};
const SETUP_MIN = 20;

const dry = process.argv.includes('--dry');
const RAW = findRaw();
const byDay = {};
const utcDay = ms => new Date(ms).toISOString().slice(0, 10);
const utc = ms => new Date(ms).toISOString().slice(11, 16);
let total = 0, unnamed = new Set();

for (const [dir, phone] of Object.entries(PHONES)) {
  const base = path.join(RAW, 'old-devices', dir);
  if (!fs.existsSync(base)) continue;
  const file = fs.readdirSync(base).filter(f => /^apps-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop();
  if (!file) continue;
  const src = `_raw/old-devices/${dir}/${file}`;
  const groups = {};
  for (const a of JSON.parse(fs.readFileSync(path.join(base, file), 'utf8')).apps) {
    const ms = new Date(String(a.firstInstall).replace(' ', 'T')).getTime();
    if (!ms || new Date(ms).getFullYear() < 2010) continue;
    (groups[utcDay(ms)] ||= []).push({ ms, pkg: a.package });
  }
  const firstDay = Object.keys(groups).sort()[0];
  for (const [d, xs] of Object.entries(groups)) {
    xs.sort((a, b) => a.ms - b.ms);
    xs.filter(x => !NAMES[x.pkg]).forEach(x => unnamed.add(x.pkg));
    const names = [...new Set(xs.map(x => NAMES[x.pkg]).filter(Boolean))];
    if (!names.length) continue;
    const setup = xs.length >= SETUP_MIN ? `${xs.length} apps restored from the previous phone` : d === firstDay ? 'its first apps' : null;
    const line = setup
      ? `- [${utc(xs[0].ms)}] **Set up ${phone}** (${setup}): ${names.join(', ')} — *Source: ${src}*`
      : `- [${utc(xs[0].ms)}] **Installed on ${phone}**: ${names.join(', ')} — *Source: ${src}*`;
    (byDay[utcDay(xs[0].ms)] ||= []).push({ ms: xs[0].ms, line });
    total += names.length;
  }
}

if (dry) for (const [d, xs] of Object.entries(byDay).sort()) for (const e of xs) console.log(d, e.line.slice(0, 200));
const r = insertDaily(byDay, { dry });
console.log(`${total} apps named; left out (no name): ${[...unnamed].join(' ') || 'none'}`);
console.log(`${dry ? '[dry] ' : ''}${r.added} lines: ${r.created} new day files, ${r.updated} updated`);
