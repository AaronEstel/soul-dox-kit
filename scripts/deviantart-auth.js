#!/usr/bin/env node
// One-time DeviantArt authorization for a separate token, for a job that runs elsewhere (immich_deviantart.py on
// the photo server, say). Opens the browser to approve the app (DA_CLIENT_ID / DA_CLIENT_SECRET from the archive's
// .env, the same app fetch-deviantart.js uses, redirect URI http://localhost:8080/callback), then writes the token
// (with its refresh token) to the file given. Each token is its own grant, so refreshing one never breaks another.
//
//   node scripts/deviantart-auth.js <out.json> [--scope "basic browse gallery stash"]

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');
const { DATA } = require('./lib/paths');

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--scope');
const scope = args.includes('--scope') ? args[args.indexOf('--scope') + 1] : 'basic browse gallery stash';
if (!out) { console.error('usage: node scripts/deviantart-auth.js <out.json> [--scope "basic browse gallery stash"]'); process.exit(1); }

const envPath = path.join(DATA, '.env');
if (fs.existsSync(envPath)) for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
  const eq = line.indexOf('=');
  if (eq > 0 && !process.env[line.slice(0, eq).trim()]) process.env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^"|"$/g, '');
}
const { DA_CLIENT_ID: id, DA_CLIENT_SECRET: secret } = process.env;
if (!id || !secret) { console.error('No DA_CLIENT_ID / DA_CLIENT_SECRET in the archive .env (see fetch-deviantart.js for setup).'); process.exit(1); }
const REDIRECT = 'http://localhost:8080/callback';

function tokenRequest(params) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(params).toString();
    const req = https.request({ hostname: 'www.deviantart.com', path: '/oauth2/token', method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'SoulDox/1.0' } }, (res) => {
      let data = '';
      res.on('data', (d) => (data += d));
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { reject(new Error(`token endpoint said ${res.statusCode}: ${data.slice(0, 200)}`)); } });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const authUrl = 'https://www.deviantart.com/oauth2/authorize?' + new URLSearchParams({
  response_type: 'code', client_id: id, redirect_uri: REDIRECT, scope, code_challenge: challenge, code_challenge_method: 'S256' });

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost:8080');
  if (u.pathname !== '/callback') { res.statusCode = 404; return res.end(); }
  const code = u.searchParams.get('code'), err = u.searchParams.get('error');
  if (err) { res.end(`<h2>DeviantArt said: ${err}</h2>`); console.error(`refused: ${err} ${u.searchParams.get('error_description') || ''}`); server.close(); process.exitCode = 1; return; }
  if (!code) return res.end();
  try {
    const t = await tokenRequest({ grant_type: 'authorization_code', client_id: id, client_secret: secret, redirect_uri: REDIRECT, code, code_verifier: verifier });
    if (!t.access_token) throw new Error(JSON.stringify(t).slice(0, 300));
    t.expires_at = Date.now() + t.expires_in * 1000;
    t._scope = scope;
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(t), { mode: 0o600 });
    res.end('<h2>Authorized. You can close this tab.</h2>');
    console.log(`authorized (${t.scope || scope}); token written to ${out}`);
  } catch (e) { res.end('<h2>Something went wrong; see the terminal.</h2>'); console.error(e.message); process.exitCode = 1; }
  server.close();
});
server.listen(8080, '127.0.0.1', () => {
  console.log(`Waiting for DeviantArt on http://localhost:8080/callback (scope: ${scope})`);
  console.log(`If no browser tab opens, open this:\n${authUrl}`);
  exec(`${process.platform === 'win32' ? 'start ""' : process.platform === 'darwin' ? 'open' : 'xdg-open'} "${authUrl}"`);
});
setTimeout(() => { console.error('gave up waiting (10 minutes)'); process.exit(1); }, 10 * 60 * 1000).unref();
