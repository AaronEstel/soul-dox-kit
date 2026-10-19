#!/usr/bin/env node
// Download DeviantArt images and build Immich upload metadata.
// Downloads gallery (own deviations) and favorites (others' work) images.
// Output: meta/upload-metadata-deviantart.json
//
// Run after fetch-deviantart.js has populated _raw/deviantart/api/

const https = require('https');
const http  = require('http');
const fs    = require('fs');
const path  = require('path');
const { DATA, RAW } = require('./lib/paths');

const API_DIR   = path.join(RAW, 'deviantart/api');
const IMG_DIR   = path.join(RAW, 'deviantart/images');
const OUT_FILE  = path.join(DATA, 'meta/upload-metadata-deviantart.json');
const ROOT      = DATA;
const CONCURRENCY = 5;

function relPath(p) { return p.slice(ROOT.length + 1).replace(/\\/g, '/'); }

function extFromUrl(url) {
  const clean = url.split('?')[0];
  const m = clean.match(/\.(\w+)$/);
  return m ? `.${m[1].toLowerCase()}` : '.jpg';
}

function tsToISO(unixStr) {
  return new Date(parseInt(unixStr) * 1000).toISOString();
}

// ── Download with concurrency pool ──

function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    if (fs.existsSync(destPath)) return resolve(false); // already done

    const tmp = destPath + '.tmp';
    const file = fs.createWriteStream(tmp);

    const get = url.startsWith('https') ? https.get : http.get;
    get(url, res => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        file.close();
        fs.unlinkSync(tmp);
        return downloadFile(res.headers.location, destPath).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        file.close();
        fs.unlinkSync(tmp);
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      res.pipe(file);
      file.on('finish', () => {
        file.close();
        fs.renameSync(tmp, destPath);
        resolve(true);
      });
    }).on('error', err => {
      file.close();
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      reject(err);
    });
  });
}

async function runPool(tasks, concurrency) {
  const executing = new Set();
  for (const task of tasks) {
    const p = Promise.resolve().then(task).finally(() => executing.delete(p));
    executing.add(p);
    if (executing.size >= concurrency) await Promise.race(executing);
  }
  await Promise.all(executing);
}

// ── Main ──

async function main() {
  fs.mkdirSync(path.join(IMG_DIR, 'gallery'),   { recursive: true });
  fs.mkdirSync(path.join(IMG_DIR, 'favorites'), { recursive: true });

  // Load tags cache if available
  const tagsCacheFile = path.join(API_DIR, 'tags-cache.json');
  const tagsCache = fs.existsSync(tagsCacheFile)
    ? JSON.parse(fs.readFileSync(tagsCacheFile, 'utf8'))
    : {};
  const tagsCacheSize = Object.keys(tagsCache).length;
  if (tagsCacheSize > 0) console.log(`Tags cache: ${tagsCacheSize} deviations`);
  else console.log('No tags cache — run fetch-deviantart-tags.js to enrich tags');

  // Keep every tag used on own deviations, plus favorites' tags that show up on
  // FAV_TAG_MIN+ favorites (drops other artists' one-off/spam tags). DA tags are
  // nested under "deviantart/" so they stay grouped in Immich's tag tree.
  const FAV_TAG_MIN = 10;
  const galleryIds = new Set(
    JSON.parse(fs.readFileSync(path.join(API_DIR, 'gallery.json'), 'utf8')).map(d => d.deviationid)
  );
  const keepTags = new Set();
  const favTagCounts = {};
  for (const [id, tags] of Object.entries(tagsCache)) {
    for (const t of tags || []) {
      if (galleryIds.has(id)) keepTags.add(t);
      else favTagCounts[t] = (favTagCounts[t] || 0) + 1;
    }
  }
  for (const [t, n] of Object.entries(favTagCounts)) if (n >= FAV_TAG_MIN) keepTags.add(t);
  console.log(`DA tags kept: ${keepTags.size} (own + favorites' tags used ${FAV_TAG_MIN}+ times)`);

  function deviationTags(dev, baseTag) {
    const extra = (tagsCache[dev.deviationid] || [])
      .filter(t => keepTags.has(t))
      .map(t => `deviantart/${t}`);
    return ['deviantart', baseTag, ...extra];
  }

  // Load folders cache if available
  const foldersCacheFile = path.join(API_DIR, 'folders-cache.json');
  const foldersCache = fs.existsSync(foldersCacheFile)
    ? JSON.parse(fs.readFileSync(foldersCacheFile, 'utf8'))
    : { gallery: {}, favorites: {} };
  const foldersCacheSize = Object.keys(foldersCache.gallery).length + Object.keys(foldersCache.favorites).length;
  if (foldersCacheSize > 0) console.log(`Folders cache: ${Object.keys(foldersCache.gallery).length} gallery, ${Object.keys(foldersCache.favorites).length} favorites mapped`);
  else console.log('No folders cache — run fetch-deviantart-folders.js to add folder albums');

  function deviationAlbums(dev, baseAlbum, folderMap) {
    const folders = folderMap[dev.deviationid] || [];
    const extra = folders.map(f => `${baseAlbum}/${f}`);
    return [baseAlbum, ...extra];
  }

  const metadata = {};
  let dlNew = 0, dlSkip = 0, dlFail = 0;

  // ── Gallery (own deviations) ──

  const galleryFile = path.join(API_DIR, 'gallery.json');
  if (!fs.existsSync(galleryFile)) {
    console.error('gallery.json not found — run fetch-deviantart.js first');
    process.exit(1);
  }

  const gallery = JSON.parse(fs.readFileSync(galleryFile, 'utf8'));
  const galleryWithImages = gallery.filter(d => d.content?.src && !d.is_deleted);
  console.log(`Gallery: ${gallery.length} total, ${galleryWithImages.length} with images`);

  const galleryTasks = galleryWithImages.map(dev => async () => {
    const ext  = extFromUrl(dev.content.src);
    const dest = path.join(IMG_DIR, 'gallery', `${dev.deviationid}${ext}`);
    try {
      const isNew = await downloadFile(dev.content.src, dest);
      isNew ? dlNew++ : dlSkip++;
    } catch (e) {
      dlFail++;
      return; // skip metadata for failed downloads
    }

    if (!fs.existsSync(dest)) return;

    metadata[relPath(dest)] = {
      timestamp:   tsToISO(dev.published_time),
      description: `DeviantArt: ${dev.title}`,
      tags:        deviationTags(dev, 'deviantart-own'),
      albums:      deviationAlbums(dev, 'deviantart/gallery', foldersCache.gallery),
    };

    const total = dlNew + dlSkip + dlFail;
    if (total % 50 === 0) process.stdout.write(`\r  gallery: ${total}/${galleryWithImages.length}`);
  });

  await runPool(galleryTasks, CONCURRENCY);
  console.log(`\n  Gallery done — new: ${dlNew}, skipped: ${dlSkip}, failed: ${dlFail}`);

  // ── Favorites ──

  const favFile = path.join(API_DIR, 'favorites.json');
  if (fs.existsSync(favFile)) {
    const favorites = JSON.parse(fs.readFileSync(favFile, 'utf8'));
    const favsWithImages = favorites.filter(d => d.content?.src && !d.is_deleted);
    console.log(`Favorites: ${favorites.length} total, ${favsWithImages.length} with images`);

    let fDlNew = 0, fDlSkip = 0, fDlFail = 0;

    const favTasks = favsWithImages.map(dev => async () => {
      const ext  = extFromUrl(dev.content.src);
      const dest = path.join(IMG_DIR, 'favorites', `${dev.deviationid}${ext}`);
      try {
        const isNew = await downloadFile(dev.content.src, dest);
        isNew ? fDlNew++ : fDlSkip++;
      } catch (e) {
        fDlFail++;
        return;
      }

      if (!fs.existsSync(dest)) return;

      // Use original published_time as the date anchor (not the favorite date — unknown)
      metadata[relPath(dest)] = {
        timestamp:   tsToISO(dev.published_time),
        description: `DeviantArt fav: "${dev.title}" by ${dev.author?.username || 'unknown'}`,
        tags:        deviationTags(dev, 'deviantart-favorite'),
        albums:      deviationAlbums(dev, 'deviantart/favorites', foldersCache.favorites),
      };

      const total = fDlNew + fDlSkip + fDlFail;
      if (total % 100 === 0) process.stdout.write(`\r  favorites: ${total}/${favsWithImages.length}`);
    });

    await runPool(favTasks, CONCURRENCY);
    console.log(`\n  Favorites done — new: ${fDlNew}, skipped: ${fDlSkip}, failed: ${fDlFail}`);
  }

  fs.writeFileSync(OUT_FILE, JSON.stringify(metadata, null, 2));
  console.log(`\nMetadata written: ${Object.keys(metadata).length} files → ${OUT_FILE}`);
  console.log('Next: node scripts/immich-upload.js _raw/deviantart/images --metadata=meta/upload-metadata-deviantart.json');
}

main().catch(e => { console.error('\nError:', e.message); process.exit(1); });
