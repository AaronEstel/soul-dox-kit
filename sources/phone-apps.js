// App installs from a phone's installed-apps list, captured over adb into _raw/old-devices/<phone>/apps-YYYY-MM-DD.json
// ({ apps: [{ package, firstInstall, … }] }, times in the phone's local time, read as this computer's). Phones are
// config.devices.appLists ({ '<folder>': 'the Pixel' }). Only apps still installed when the list was taken show up,
// each on the day it was first installed; the day dozens arrive at once, and the list's earliest day, are the
// phone's setup. Packages without a name (config.devices.appNames adds names) and preinstalled apps are left out.

const fs = require('fs');
const path = require('path');
const { localStamp } = require('../scripts/lib/local-time');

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
};
const SETUP_MIN = 20;

module.exports = {
  id: 'phone-apps',
  name: 'Phone app installs',
  describe: "a phone's apps list over adb into _raw/old-devices/<phone>/apps-YYYY-MM-DD.json (config.devices.appLists)",
  folder: 'old-devices',
  detect: (ctx) => Object.keys((ctx.config.devices || {}).appLists || {}).length > 0,
  dedupe: 'label',
  dump: false,

  *read(ctx) {
    const names = { ...NAMES, ...(ctx.config.devices.appNames || {}) };
    for (const [dir, phone] of Object.entries(ctx.config.devices.appLists)) {
      const base = path.join(ctx.RAW, 'old-devices', dir);
      if (!fs.existsSync(base)) continue;
      const file = fs.readdirSync(base).filter((f) => /^apps-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop();
      if (!file) continue;
      const apps = JSON.parse(fs.readFileSync(path.join(base, file), 'utf8')).apps
        .map((a) => ({ ...a, ms: new Date(String(a.firstInstall).replace(' ', 'T')).getTime() }))
        .filter((a) => a.ms && new Date(a.ms).getFullYear() >= 2010);   // preinstalled apps carry a 2008/2009 date
      const firstDay = apps.map((a) => localStamp(a.ms).day).sort()[0];
      for (const a of apps) {
        yield { id: `${dir}:${a.package}`, kind: 'install', time: a.ms, text: names[a.package] || a.package,
          data: { phone, named: names[a.package] || null, firstDay }, ref: { file: ctx.rel(path.join(base, file)) } };
      }
    }
  },

  lines(records) {
    const by = new Map();
    for (const r of records) (by.get(r.data.phone) || by.set(r.data.phone, []).get(r.data.phone)).push(r);
    const out = [];
    for (const [phone, xs] of by) {
      xs.sort((a, b) => a.time - b.time);
      const named = [...new Set(xs.map((x) => x.data.named).filter(Boolean))];
      if (!named.length) continue;
      const day = localStamp(xs[0].time).day;
      const setup = xs.length >= SETUP_MIN ? `${xs.length} apps restored from the previous phone` : day === xs[0].data.firstDay ? 'its first apps' : null;
      out.push(setup ? { time: xs[0].time, label: `Set up ${phone}`, aside: setup, text: named.join(', '), ref: xs[0].ref }
        : { time: xs[0].time, label: `Installed on ${phone}`, text: named.join(', '), ref: xs[0].ref });
    }
    return out;
  },
};
