#!/usr/bin/env node
// Spotify's "recently played", through its Web API: the listening since the last data export, which otherwise
// waits months for the next one. Spotify only ever gives the last 50 tracks, so this is made to run often (every
// hour: scripts/install-upkeep.ps1 -Spotify); each run is one request, and it won't ask again within 45 minutes of
// the last time, however it is started. New plays are added to _raw/Spotify/api/recent.jsonl, from which
// sources/spotify-recent.js makes the day lines for the days no export covers yet. Podcasts aren't in it (the API
// leaves them out); they come with the exports.
//
// Set up once:
//   1. developer.spotify.com/dashboard → Create app (it needs your account to have Premium). Redirect URI:
//      http://127.0.0.1:8888/callback   API: Web API. Put its Client ID in the data repo's .env as SPOTIFY_CLIENT_ID.
//   2. node scripts/fetch-spotify-recent.js --auth     opens the browser to approve reading "recently played"
//      (nothing else is asked for), and keeps the token in _raw/Spotify/api/.token.json
//
// Usage: node scripts/fetch-spotify-recent.js [--auth] [--dry]

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { exec } = require('child_process');
const { RAW } = require('./lib/paths');
const { env } = require('./lib/upkeep');

const DIR = path.join(RAW, 'Spotify', 'api');
const TOKEN = path.join(DIR, '.token.json');
const STATE = path.join(DIR, 'state.json');
const OUT = path.join(DIR, 'recent.jsonl');
const REDIRECT = 'http://127.0.0.1:8888/callback';
const SCOPE = 'user-read-recently-played';
const FLOOR_MS = 45 * 60000;

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const saveToken = (t) => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(TOKEN, JSON.stringify(t), { mode: 0o600 }); };

async function tokenRequest(params) {
  const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Spotify's sign-in said ${r.status}: ${j.error_description || j.error || 'no token'}`);
  return j;
}

// One-time approval in the browser (authorization code with PKCE: no client secret is kept anywhere)
function authorize(clientId) {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const stateParam = crypto.randomBytes(12).toString('hex');
  const url = `https://accounts.spotify.com/authorize?${new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPE, code_challenge_method: 'S256', code_challenge: challenge, state: stateParam })}`;
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, REDIRECT);
      if (u.pathname !== '/callback') { res.statusCode = 404; return res.end(); }
      const done = (err, html) => { res.setHeader('Content-Type', 'text/html'); res.end(`<h2>${html}</h2>`); server.close(); if (err) reject(err); else resolve(); };
      if (u.searchParams.get('error')) return done(new Error(`Spotify refused: ${u.searchParams.get('error')}`), 'Spotify refused; see the terminal.');
      if (u.searchParams.get('state') !== stateParam || !u.searchParams.get('code')) return done(new Error('the answer didn\'t match what was asked'), 'Something went wrong; see the terminal.');
      try {
        const t = await tokenRequest({ grant_type: 'authorization_code', code: u.searchParams.get('code'), redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
        saveToken({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + t.expires_in * 1000 });
        done(null, 'Authorized. You can close this tab.');
      } catch (e) { done(e, 'Something went wrong; see the terminal.'); }
    });
    server.on('error', reject);
    server.listen(8888, '127.0.0.1', () => {
      console.log(`Waiting for Spotify on ${REDIRECT}\nIf no browser tab opens, open this:\n${url}`);
      exec(`${process.platform === 'win32' ? 'start ""' : process.platform === 'darwin' ? 'open' : 'xdg-open'} "${url}"`);
    });
    setTimeout(() => { server.close(); reject(new Error('gave up waiting (10 minutes)')); }, 10 * 60000).unref();
  });
}

// A token that works now: the saved one, renewed when it has run out (Spotify may give a new refresh token then)
async function accessToken(clientId) {
  const t = readJson(TOKEN, null);
  if (!t || !t.refresh_token) throw new Error('not signed in to Spotify yet: node scripts/fetch-spotify-recent.js --auth');
  if (t.expires_at - 60000 > Date.now()) return t.access_token;
  let n;
  try { n = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId }); } catch (e) {
    throw new Error(`${e.message}. If the approval was withdrawn or has lapsed: node scripts/fetch-spotify-recent.js --auth`);
  }
  saveToken({ access_token: n.access_token, refresh_token: n.refresh_token || t.refresh_token, expires_at: Date.now() + n.expires_in * 1000 });
  return n.access_token;
}

async function main() {
  const clientId = env().SPOTIFY_CLIENT_ID;
  if (!clientId) { console.error('SPOTIFY_CLIENT_ID is needed in .env (the Client ID of your app at developer.spotify.com/dashboard)'); process.exit(1); }
  if (args.includes('--auth')) { await authorize(clientId); console.log(`Signed in; the token is in ${path.relative(process.cwd(), TOKEN)}`); return; }

  const state = readJson(STATE, {});
  const since = Date.now() - Date.parse(state.at || 0);
  if (since < FLOOR_MS) { console.log(`Spotify: asked ${Math.round(since / 60000)} minutes ago, not again within 45`); return; }

  const token = await accessToken(clientId);
  const after = state.lastPlayed || 0;   // ms of the newest play saved
  const r = await fetch(`https://api.spotify.com/v1/me/player/recently-played?limit=50${after ? `&after=${after}` : ''}`, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 429) throw new Error(`Spotify says to slow down (retry after ${r.headers.get('retry-after') || '?'} s); left for the next run`);
  if (!r.ok) throw new Error(`recently-played said ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const items = ((await r.json()).items || [])
    .map((i) => ({ ms: Date.parse(i.played_at), played_at: i.played_at, track: i.track?.name || '', artist: (i.track?.artists || []).map((a) => a.name).join(', '), album: i.track?.album?.name || '',
      duration_ms: i.track?.duration_ms || 0, uri: i.track?.uri || '', context: i.context?.uri || null }))
    .filter((p) => Number.isFinite(p.ms) && p.ms > after && p.track)
    .sort((a, b) => a.ms - b.ms);

  // 50 new plays is all Spotify had: there may have been more that are gone now
  const full = after && items.length >= 50 ? ' (all 50 it keeps were new: some plays before these may have been missed)' : '';
  if (dry) { console.log(`Spotify: ${items.length} new plays${full}; nothing was saved (--dry)`); return; }
  fs.mkdirSync(DIR, { recursive: true });
  if (items.length) fs.appendFileSync(OUT, items.map(({ ms, ...p }) => `${JSON.stringify(p)}\n`).join(''));
  fs.writeFileSync(STATE, `${JSON.stringify({ at: new Date().toISOString(), lastPlayed: items.length ? items[items.length - 1].ms : after }, null, 2)}\n`);
  console.log(`Spotify: ${items.length} new plays saved to _raw/Spotify/api/recent.jsonl${full}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
