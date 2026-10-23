#!/usr/bin/env node
// Fetch DeviantArt gallery, favorites, notes, and comments via OAuth2 API.
// Saves raw JSON to _raw/deviantart/api/ for parse-deviantart.js to ingest.
//
// Setup:
//   1. https://www.deviantart.com/developers/apps → Create app
//      - Set redirect URI exactly to: http://localhost:8080/callback
//   2. Add to .env:
//        DA_CLIENT_ID=your_client_id
//        DA_CLIENT_SECRET=your_client_secret
//   3. node scripts/fetch-deviantart.js

const https   = require('https');
const http    = require('http');
const fs      = require('fs');
const path    = require('path');
const crypto  = require('crypto');
const { exec } = require('child_process');
const { URLSearchParams } = require('url');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');

// Note: 'note' scope is included but DeviantArt's Notes API is gated behind
// a higher privilege level not available to standard OAuth apps. Notes fetch
// will gracefully report this and skip. No workaround known.
const REQUIRED_SCOPE = 'basic browse gallery collection note';

function generatePKCE() {
  const verifier  = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

// Load .env
const envPath = path.join(DATA, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) process.env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^"|"$/g, '');
  }
}

const CLIENT_ID     = process.env.DA_CLIENT_ID;
const CLIENT_SECRET = process.env.DA_CLIENT_SECRET;
const REDIRECT_URI  = 'http://localhost:8080/callback';
const USERNAME      = config.owner.handles.deviantart;
const API_OUT       = path.join(RAW, 'deviantart/api');
const TOKEN_FILE    = path.join(API_OUT, '.token.json');

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error(`
Missing DeviantArt credentials.

1. Go to: https://www.deviantart.com/developers/apps
2. Click "Register your Application"
3. Set the OAuth2 redirect URI to: http://localhost:8080/callback
4. Copy the client_id and client_secret, add to .env:
     DA_CLIENT_ID=your_client_id
     DA_CLIENT_SECRET=your_client_secret
5. Re-run: node scripts/fetch-deviantart.js
`);
  process.exit(1);
}

fs.mkdirSync(API_OUT, { recursive: true });

// ── HTTP helpers ──

function apiGet(urlStr, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      headers: {
        Authorization: `Bearer ${token}`,
        'User-Agent': 'SoulDox/1.0 (personal archive)',
      }
    }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try { resolve(JSON.parse(body)); }
        catch { reject(new Error(`JSON parse error (status ${res.statusCode}): ${body.slice(0, 300)}`)); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function tokenRequest(params) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(params).toString();
    const req = https.request({
      hostname: 'www.deviantart.com',
      path: '/oauth2/token',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        'User-Agent': 'SoulDox/1.0',
      }
    }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => resolve(JSON.parse(data)));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── Token management ──

async function getToken() {
  if (fs.existsSync(TOKEN_FILE)) {
    const cached = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));

    // Re-auth if scope changed
    if (cached._scope !== REQUIRED_SCOPE) {
      console.log('Scope changed — re-authorizing to add new permissions...');
      fs.unlinkSync(TOKEN_FILE);
    } else if (cached.expires_at > Date.now() + 60_000) {
      console.log('Using cached token.');
      return cached.access_token;
    } else if (cached.refresh_token) {
      console.log('Refreshing token...');
      const result = await tokenRequest({
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        refresh_token: cached.refresh_token,
      });
      if (result.access_token) {
        result.expires_at = Date.now() + result.expires_in * 1000;
        result._scope = REQUIRED_SCOPE;
        fs.writeFileSync(TOKEN_FILE, JSON.stringify(result));
        return result.access_token;
      }
    }
  }

  // A scheduled run can't click "Authorize"; say so and stop instead of waiting on a browser forever.
  if (process.argv.includes('--unattended')) {
    console.error('DeviantArt login needs renewing (no token, the scope changed, or the refresh was refused). Run node scripts/fetch-deviantart.js --incremental by hand once.');
    process.exit(3);
  }

  // Full authorization code flow with PKCE
  return new Promise((resolve, reject) => {
    const { verifier, challenge } = generatePKCE();

    const authUrl = 'https://www.deviantart.com/oauth2/authorize?' +
      new URLSearchParams({
        response_type: 'code',
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        scope: REQUIRED_SCOPE,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      });

    console.log('\nOpening browser for DeviantArt authorization...');
    console.log('If it does not open, paste this URL manually:\n');
    console.log(authUrl + '\n');

    exec(`start "" "${authUrl}"`);

    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://localhost:8080');
      const code = u.searchParams.get('code');
      const err  = u.searchParams.get('error');

      if (err) {
        res.end(`<h2>Error: ${err} — ${u.searchParams.get('error_description') || ''}</h2>`);
        server.close();
        reject(new Error(`OAuth error: ${err}: ${u.searchParams.get('error_description')}`));
        return;
      }
      if (!code) return;

      res.end('<h2>Authorized! You can close this tab.</h2>');
      server.close();

      try {
        const result = await tokenRequest({
          grant_type: 'authorization_code',
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          redirect_uri: REDIRECT_URI,
          code,
          code_verifier: verifier,
        });
        if (!result.access_token) throw new Error(JSON.stringify(result));
        result.expires_at = Date.now() + result.expires_in * 1000;
        result._scope = REQUIRED_SCOPE;
        fs.writeFileSync(TOKEN_FILE, JSON.stringify(result));
        console.log('Authorization successful.');
        resolve(result.access_token);
      } catch (e) { reject(e); }
    });

    server.listen(8080, () => console.log('Waiting for OAuth callback on port 8080...'));
  });
}

// ── Paginated API fetch with retry/backoff ──

async function apiGetWithRetry(urlStr, token, retries = 5) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const data = await apiGet(urlStr, token);
    if (!data.error) return data;

    const isRateLimit = /limit|throttl|too many/i.test(data.error_description || data.error || '');
    if (!isRateLimit || attempt === retries) {
      throw new Error(`API error: ${data.error_description || JSON.stringify(data)}`);
    }

    const wait = Math.min(60000, 5000 * 2 ** attempt);
    console.log(`\n  Rate limited — waiting ${wait / 1000}s before retry ${attempt + 1}/${retries}...`);
    await new Promise(r => setTimeout(r, wait));
  }
}

async function fetchAll(token, endpoint, extraParams = {}) {
  const results = [];
  let offset = 0;

  while (true) {
    const qs = new URLSearchParams({
      username: USERNAME,
      limit: 24,
      offset,
      mature_content: 'true',
      ...extraParams,
    });
    const url = `https://www.deviantart.com/api/v1/oauth2/${endpoint}?${qs}`;
    const data = await apiGetWithRetry(url, token);

    const batch = data.results || [];
    results.push(...batch);
    process.stdout.write(`\r  ${endpoint}: ${results.length} items`);

    if (!data.has_more || batch.length === 0) break;
    offset = data.next_offset ?? offset + 24;

    await new Promise(r => setTimeout(r, 500));
  }

  console.log();
  return results;}

// ── Comments on own deviations ──

async function fetchComments(token, gallery) {
  const outDir = path.join(API_OUT, 'comments');
  fs.mkdirSync(outDir, { recursive: true });

  const withComments = gallery.filter(d => d.stats?.comments > 0);
  console.log(`  ${withComments.length} deviations have comments (skipping ${gallery.length - withComments.length} with 0)`);

  let done = 0;
  for (const dev of withComments) {
    const outFile = path.join(outDir, `${dev.deviationid}.json`);
    if (fs.existsSync(outFile)) { done++; continue; }

    const qs = new URLSearchParams({ maxdepth: 5, limit: 50, mature_content: 'true' });
    const url = `https://www.deviantart.com/api/v1/oauth2/comments/deviation/${dev.deviationid}?${qs}`;
    try {
      const data = await apiGet(url, token);
      if (!data.error) {
        fs.writeFileSync(outFile, JSON.stringify({ deviation: dev, comments: data.thread || [] }));
      }
    } catch (e) {
      console.error(`\n  Warning: failed to fetch comments for ${dev.deviationid}: ${e.message}`);
    }

    done++;
    process.stdout.write(`\r  comments: ${done}/${withComments.length}`);
    await new Promise(r => setTimeout(r, 400));
  }
  console.log();
}

// ── Notes (DMs) ──

async function fetchNotes(token) {
  const outDir = path.join(API_OUT, 'notes');
  fs.mkdirSync(outDir, { recursive: true });

  // List note folders
  const foldersUrl = `https://www.deviantart.com/api/v1/oauth2/notes/folders`;
  const foldersData = await apiGet(foldersUrl, token);

  if (foldersData.error) {
    console.log(`  Notes API error: ${foldersData.error_description || foldersData.error}`);
    console.log('  (Notes may require additional account permissions — skipping)');
    return;
  }

  const folders = foldersData.results || [];
  console.log(`  Found ${folders.length} note folders`);
  fs.writeFileSync(path.join(outDir, 'folders.json'), JSON.stringify(folders, null, 2));

  for (const folder of folders) {
    const notes = [];
    let offset = 0;
    while (true) {
      const qs = new URLSearchParams({ limit: 50, offset });
      const url = `https://www.deviantart.com/api/v1/oauth2/notes/${folder.folder_id}?${qs}`;
      const data = await apiGet(url, token);
      if (data.error || !data.results) break;
      notes.push(...data.results);
      process.stdout.write(`\r  notes/${folder.title}: ${notes.length} items`);
      if (!data.has_more) break;
      offset = data.next_offset ?? offset + 50;
      await new Promise(r => setTimeout(r, 300));
    }
    console.log();
    fs.writeFileSync(
      path.join(outDir, `${folder.folder_id}.json`),
      JSON.stringify({ folder, notes }, null, 2)
    );
    console.log(`  Saved ${notes.length} notes from "${folder.title}"`);
  }
}

// ── Main ──

const FORCE       = process.argv.includes('--force');
const INCREMENTAL = process.argv.includes('--incremental');

async function fetchAndSave(token, endpoint, outFile, extraParams = {}) {
  if (!FORCE && !INCREMENTAL && fs.existsSync(outFile)) {
    const existing = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    console.log(`  Skipping ${endpoint} — already have ${existing.length} items (--force to re-fetch, --incremental for new only)`);
    return existing;
  }

  if (INCREMENTAL && fs.existsSync(outFile)) {
    const existing = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    const knownIds = new Set(existing.map(d => d.deviationid));
    console.log(`  Incremental fetch of ${endpoint} (${knownIds.size} known, fetching until overlap)...`);

    // Fetch pages until we hit a known ID — gallery returns newest-first
    const newItems = [];
    let offset = 0;
    let hitKnown = false;

    while (!hitKnown) {
      const qs = new URLSearchParams({
        username: USERNAME, limit: 24, offset, mature_content: 'true', ...extraParams,
      });
      const url = `https://www.deviantart.com/api/v1/oauth2/${endpoint}?${qs}`;
      const data = await apiGetWithRetry(url, token);
      const batch = data.results || [];

      for (const item of batch) {
        if (knownIds.has(item.deviationid)) { hitKnown = true; break; }
        newItems.push(item);
      }

      process.stdout.write(`\r  ${endpoint}: ${newItems.length} new items fetched`);
      if (!data.has_more || batch.length === 0) break;
      offset = data.next_offset ?? offset + 24;
      await new Promise(r => setTimeout(r, 500));
    }

    console.log();
    if (newItems.length === 0) {
      console.log(`  No new items since last fetch.`);
      return existing;
    }

    // Merge new items at front (newest-first order preserved)
    const merged = [...newItems, ...existing];
    fs.writeFileSync(outFile, JSON.stringify(merged, null, 2));
    console.log(`  Added ${newItems.length} new items → ${merged.length} total`);
    return merged;
  }

  const results = await fetchAll(token, endpoint, extraParams);
  fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
  return results;
}

async function main() {
  const token = await getToken();

  console.log('\nFetching gallery (all deviations)...');
  const gallery = await fetchAndSave(token, 'gallery/all', path.join(API_OUT, 'gallery.json'));
  console.log(`  ${gallery.length} deviations`);

  console.log('Fetching favorites/collections...');
  const favorites = await fetchAndSave(token, 'collections/all', path.join(API_OUT, 'favorites.json'));
  console.log(`  ${favorites.length} favorites`);

  console.log('Fetching comments on own deviations...');
  await fetchComments(token, gallery);

  console.log('Fetching notes (DMs)...');
  await fetchNotes(token);

  console.log('\nAll done. Next steps:');
  console.log('  node scripts/parse-deviantart.js          — ingest into timeline');
  console.log('  node scripts/fetch-deviantart-tags.js     — fetch per-deviation tags (slow, resumable)');
  console.log('  node scripts/build-deviantart-metadata.js — download images for Immich');
  console.log('\nFlags: --incremental (new deviations only), --force (re-fetch everything), --unattended (never open a browser to log in; exit 3 instead)');
}

main().catch(e => { console.error('\nError:', e.message); process.exit(1); });
