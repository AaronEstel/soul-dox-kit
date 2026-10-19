#!/usr/bin/env node
// Build metadata JSON for Twitter exports to use with immich-apply-metadata.js.
// Outputs: meta/upload-metadata-twitter.json
//
// Usage: node scripts/build-twitter-metadata.js

const fs = require('fs');
const path = require('path');
const config = require('./lib/config');
const { DATA } = require('./lib/paths');

const ROOT = DATA;
const OUT_PATH = path.join(ROOT, 'meta/upload-metadata-twitter.json');

const TWITTER_EPOCH = 1288834974657n;

function snowflakeToDate(id) {
  try {
    const ms = (BigInt(id) >> 22n) + TWITTER_EPOCH;
    return new Date(Number(ms)).toISOString();
  } catch { return null; }
}

function stripTco(text) {
  if (!text) return '';
  return text.replace(/https?:\/\/t\.co\/\S+/g, '').replace(/\s+/g, ' ').trim();
}

function loadJs(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const text = fs.readFileSync(filePath, 'utf8');
  return eval(text.replace(/^window\.YTD\.\w+\.part\d+ = /, ''));
}

function relPath(absPath) {
  return absPath.slice(ROOT.length + 1).replace(/\\/g, '/');
}

const metadata = {};

function ensure(filePath) {
  const rel = relPath(filePath);
  if (!metadata[rel]) metadata[rel] = { tags: [], albums: [] };
  return metadata[rel];
}

function addTag(filePath, tag) {
  const m = ensure(filePath);
  if (!m.tags.includes(tag)) m.tags.push(tag);
}

function addAlbum(filePath, album) {
  const m = ensure(filePath);
  if (!m.albums.includes(album)) m.albums.push(album);
}

// Alt account usernames — treated separately from the main account (config.owner.handles.twitterAlts)
const ALT_USERNAMES = new Set(config.owner.handles.twitterAlts || []);

function processExport(exportDir) {
  const accountData = loadJs(path.join(exportDir, 'data/account.js'));
  const username = accountData?.[0]?.account?.username || 'unknown';
  const isAlt = ALT_USERNAMES.has(username);
  const prefix = isAlt ? 'twitter/alt' : 'twitter';

  console.log(`\nProcessing @${username} (${isAlt ? 'alt' : 'main'})`);

  // ── Tweets ────────────────────────────────────────────────────────────────

  const tweetsData = loadJs(path.join(exportDir, 'data/tweets.js'));
  const tweetsMediaDir = path.join(exportDir, 'data/tweets_media');

  if (tweetsData && fs.existsSync(tweetsMediaDir)) {
    let origCount = 0, rtCount = 0;
    for (const item of tweetsData) {
      const t = item.tweet;
      // extended_entities has all media items; entities.media only has the first
      const mediaItems = t?.extended_entities?.media || t?.entities?.media;
      if (!mediaItems) continue;

      const tweetId = t.id_str;
      const text = stripTco(t.full_text || '');
      const timestamp = snowflakeToDate(tweetId);
      const isRetweet = t.full_text.startsWith('RT @') || !!t.retweeted_status;

      for (const m of mediaItems) {
        const candidates = [];
        if (m.type === 'video' || m.type === 'animated_gif') {
          // Video: use the variant filenames (strip query strings)
          for (const v of (m.video_info?.variants || [])) {
            if (!v.url.endsWith('.mp4') && !v.url.includes('.mp4?')) continue;
            candidates.push(path.basename(v.url.split('?')[0]));
          }
        }
        // Always include the still image (thumbnail or photo)
        if (m.media_url_https) candidates.push(path.basename(m.media_url_https));

        for (const mediaFilename of candidates) {
          const filePath = path.join(tweetsMediaDir, `${tweetId}-${mediaFilename}`);
          if (!fs.existsSync(filePath)) continue;

          const entry = ensure(filePath);
          if (timestamp) entry.timestamp = timestamp;
          if (text) entry.description = text;
          addTag(filePath, 'twitter');
          addTag(filePath, isRetweet ? 'reposted' : 'posted');
          addAlbum(filePath, 'twitter');
          addAlbum(filePath, `${prefix}/tweets`);
          if (isRetweet) addAlbum(filePath, `${prefix}/retweets`);
          isRetweet ? rtCount++ : origCount++;
        }
      }
    }
    console.log(`  Tweets: ${origCount} original, ${rtCount} retweets`);
  }

  // ── Direct messages (1:1 and group) ──────────────────────────────────────

  const dmSources = [
    { js: 'direct-messages.js', dir: 'direct_messages_media', sub: 'dms' },
    { js: 'direct-messages-group.js', dir: 'direct_messages_group_media', sub: 'group-dms' },
  ];

  for (const { js, dir, sub } of dmSources) {
    const dmData = loadJs(path.join(exportDir, 'data', js));
    const dmMediaDir = path.join(exportDir, 'data', dir);
    if (!dmData || !fs.existsSync(dmMediaDir)) continue;

    let mediaCount = 0;
    for (const conv of dmData) {
      const convId = conv.dmConversation.conversationId;
      const albumName = `${prefix}/${sub}/${convId}`;

      for (const msg of conv.dmConversation.messages) {
        const mc = msg.messageCreate;
        if (!mc?.mediaUrls?.length) continue;

        const msgId = mc.id;
        const text = stripTco(mc.text || '');
        const timestamp = mc.createdAt;

        for (const mediaUrl of mc.mediaUrls) {
          const filePath = path.join(dmMediaDir, `${msgId}-${path.basename(mediaUrl)}`);
          if (!fs.existsSync(filePath)) continue;

          const entry = ensure(filePath);
          if (timestamp) entry.timestamp = timestamp;
          if (text) entry.description = text;
          addTag(filePath, 'twitter');
          addTag(filePath, 'chat');
          addAlbum(filePath, 'twitter');
          addAlbum(filePath, albumName);
          mediaCount++;
        }
      }
    }
    console.log(`  ${sub}: ${mediaCount} media files`);
  }

  // ── Fallback: any media files not yet covered ─────────────────────────────
  // Covers profile photos, grok chats, and any DM media orphaned from deleted messages.

  const MEDIA_EXTS = new Set(['.jpg','.jpeg','.png','.gif','.webp','.mp4','.mov','.webm']);

  const dirAlbumMap = {
    tweets_media: { album: `${prefix}/tweets`, tags: ['twitter'] },
    direct_messages_media: { album: `${prefix}/dms`, tags: ['twitter', 'chat'] },
    direct_messages_group_media: { album: `${prefix}/group-dms`, tags: ['twitter', 'chat'] },
    profile_media: { album: `${prefix}/profile`, tags: ['twitter'] },
    grok_chat_media: { album: `${prefix}/grok-chat`, tags: ['twitter', 'chat'] },
    moments_media: { album: `${prefix}/moments`, tags: ['twitter'] },
    moments_tweets_media: { album: `${prefix}/moments`, tags: ['twitter'] },
    deleted_tweets_media: { album: `${prefix}/deleted-tweets`, tags: ['twitter'] },
    community_tweet_media: { album: `${prefix}/community-tweets`, tags: ['twitter'] },
  };

  let fallbackCount = 0;
  const dataDir = path.join(exportDir, 'data');
  for (const [dirName, { album, tags }] of Object.entries(dirAlbumMap)) {
    const dir = path.join(dataDir, dirName);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!MEDIA_EXTS.has(path.extname(f).toLowerCase())) continue;
      const filePath = path.join(dir, f);
      const rel = relPath(filePath);
      if (metadata[rel]) continue; // already covered
      for (const tag of tags) addTag(filePath, tag);
      addAlbum(filePath, 'twitter');
      addAlbum(filePath, album);
      fallbackCount++;
    }
  }
  if (fallbackCount > 0) console.log(`  Fallback (uncovered): ${fallbackCount} files`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

const twitterRoot = path.join(ROOT, '_raw/twitter');
if (!fs.existsSync(twitterRoot)) {
  console.error('No _raw/twitter directory found');
  process.exit(1);
}

const exportDirs = fs.readdirSync(twitterRoot)
  .map(d => path.join(twitterRoot, d))
  .filter(d => fs.statSync(d).isDirectory() && fs.existsSync(path.join(d, 'data/account.js')));

if (exportDirs.length === 0) {
  console.error('No twitter export directories found');
  process.exit(1);
}

console.log(`Found ${exportDirs.length} twitter export(s)`);
for (const dir of exportDirs) processExport(dir);

// ── Write output ──────────────────────────────────────────────────────────────

const total = Object.keys(metadata).length;
console.log(`\nTotal files with metadata: ${total}`);
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(metadata, null, 2));
console.log(`Written to ${OUT_PATH}`);
