#!/usr/bin/env node
// Build Immich upload metadata for Discord media exports.
// One album per channel: discord/dm/<username> for DMs, discord/server/<name> for guilds.
// Profile pictures go into discord/pfps instead of per-channel albums.
// Timestamps are read from the DiscordChatExporter JSON exports so Immich shows
// the original sent date rather than the download date.
// Output: meta/upload-metadata-discord.json

const fs   = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');

const ROOT       = DATA;
const INDEX_PATH = path.join(ROOT, '_raw/discord/extracted/Messages/index.json');
const MEDIA_DIR  = path.join(ROOT, '_raw/discord/media');
const OUT_PATH   = path.join(ROOT, 'meta/upload-metadata-discord.json');

const index = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));

function albumForChannel(name) {
  if (!name || name === 'None' || name === 'Unknown channel') return 'discord/server/unknown';
  if (name.startsWith('Direct Message with ')) {
    const user = name
      .replace('Direct Message with ', '')
      .replace(/#\d+$/, '')
      .replace(/#0$/, '')
      .trim();
    return `discord/dm/${user}`;
  }
  const m = name.match(/^(.+) in (.+)$/);
  if (m) return `discord/server/${m[2]}/${m[1]}`;
  return `discord/server/${name}`;
}

function tagsForChannel(name) {
  const tags = ['discord'];
  if (name?.startsWith('Direct Message with ')) tags.push('discord-dm');
  else tags.push('discord-server');
  return tags;
}

// Returns { tsMap, pfpPaths, siteIconPaths }
// tsMap         — attachment/embed content paths → message timestamp
// pfpPaths      — avatar images → discord/pfps
// siteIconPaths — embed footer/author brand icons (Twitter logo, etc.) → discord/assets/site-icons
function scanChannelJson(channelDir) {
  const tsMap        = new Map();
  const pfpPaths     = new Set();
  const siteIconPaths = new Set();

  let jsonFiles;
  try {
    jsonFiles = fs.readdirSync(channelDir).filter(f => f.endsWith('.json'));
  } catch {
    return { tsMap, pfpPaths, siteIconPaths };
  }

  function toAbs(relUrl) {
    return path.resolve(channelDir, relUrl.replace(/\\/g, path.sep));
  }
  function isLocal(url) { return url && !url.startsWith('http'); }

  for (const jsonFile of jsonFiles) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(channelDir, jsonFile), 'utf8'));
    } catch {
      continue;
    }

    for (const msg of (data.messages || [])) {
      const ts = msg.timestamp;

      // Avatar URLs → pfps
      for (const person of [msg.author, ...(msg.mentions || [])]) {
        if (isLocal(person?.avatarUrl)) pfpPaths.add(toAbs(person.avatarUrl));
      }

      // Stickers → pfps bucket
      for (const sticker of (msg.stickers || [])) {
        if (isLocal(sticker.sourceUrl)) pfpPaths.add(toAbs(sticker.sourceUrl));
      }

      if (!ts) continue;

      // Message attachments → channel album with timestamp
      for (const att of (msg.attachments || [])) {
        if (isLocal(att.url)) tsMap.set(toAbs(att.url), ts);
      }

      // Embeds
      for (const embed of (msg.embeds || [])) {
        // Actual content: images, videos (Tenor GIFs etc.), thumbnails
        if (isLocal(embed.video?.url))     tsMap.set(toAbs(embed.video.url), ts);
        if (isLocal(embed.thumbnail?.url)) tsMap.set(toAbs(embed.thumbnail.url), ts);
        if (isLocal(embed.image?.url))     tsMap.set(toAbs(embed.image.url), ts);

        // Site brand icons (footer/author decorations, not content)
        if (isLocal(embed.footer?.iconUrl))  siteIconPaths.add(toAbs(embed.footer.iconUrl));
        if (isLocal(embed.author?.iconUrl))  siteIconPaths.add(toAbs(embed.author.iconUrl));
      }
    }
  }

  return { tsMap, pfpPaths, siteIconPaths };
}

const output = {};
let channelCount = 0, fileCount = 0, timestampHits = 0, timestampMisses = 0, pfpCount = 0;

if (!fs.existsSync(MEDIA_DIR)) {
  console.error('No media directory found at', MEDIA_DIR);
  process.exit(1);
}

for (const channelId of fs.readdirSync(MEDIA_DIR)) {
  const channelDir = path.join(MEDIA_DIR, channelId);
  if (!fs.statSync(channelDir).isDirectory()) continue;

  const channelName = index[channelId] || 'Unknown';
  const album = albumForChannel(channelName);
  const tags  = tagsForChannel(channelName);

  const { tsMap, pfpPaths, siteIconPaths } = scanChannelJson(channelDir);

  function walk(dir) {
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (fs.statSync(full).isDirectory()) { walk(full); continue; }
      if (!/\.(jpg|jpeg|png|gif|webp|mp4|mov|webm|mkv|pdf)$/i.test(f)) continue;

      const rel = full.slice(ROOT.length + 1).replace(/\\/g, '/');

      if (pfpPaths.has(full)) {
        output[rel] = { tags: ['discord', 'discord-pfp'], albums: ['discord/pfps'] };
        pfpCount++;
        fileCount++;
        continue;
      }

      if (siteIconPaths.has(full)) {
        // Embed footer/author brand icons (Twitter logo, Reddit icon, etc.) — not personal content
        output[rel] = { tags: ['discord', 'discord-site-icon'], albums: ['discord/assets/site-icons'] };
        pfpCount++; // reuse counter — both are "non-content" files
        fileCount++;
        continue;
      }

      const entry = { tags, albums: [album] };
      const ts = tsMap.get(full);
      if (ts) {
        entry.timestamp = new Date(ts).toISOString();
        timestampHits++;
      } else {
        timestampMisses++;
      }

      output[rel] = entry;
      fileCount++;
    }
  }

  walk(channelDir);
  channelCount++;
}

fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
console.log(`${channelCount} channels, ${fileCount} files → ${OUT_PATH}`);
console.log(`Timestamps: ${timestampHits} resolved, ${timestampMisses} missing`);
console.log(`Profile pictures: ${pfpCount} → discord/pfps`);

// Album summary
const albums = {};
for (const { albums: a } of Object.values(output)) {
  albums[a[0]] = (albums[a[0]] || 0) + 1;
}
for (const [album, count] of Object.entries(albums).sort()) {
  console.log(`  ${album}: ${count}`);
}
