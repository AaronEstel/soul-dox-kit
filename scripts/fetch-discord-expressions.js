#!/usr/bin/env node
// Saves the soundboard sounds, custom emojis and stickers of the Discord servers listed in soul-dox.config.js
// (discord.expressionServers: server ids), with the files themselves, into
//   _raw/discord/expressions/<server id>/expressions.json   what each one is, when it was added, who added it
//   _raw/discord/expressions/<server id>/{sounds,emojis,stickers}/<id>.<ext>
// then reads them into the store (sources/discord-expressions.js). Discord gives no date for these, but each id is
// a snowflake, which holds the moment it was made. Who uploaded one only comes back to members allowed to manage
// the server's expressions. What leaves a server stays in expressions.json with the date a fetch first missed it.
//
// It signs in as a bot (DISCORD_BOT_TOKEN in .env: an application's bot from discord.com/developers, invited to the
// servers), which is what Discord allows a program to do; it reads only the servers that bot is in and says which
// of the listed ones it isn't. It no longer uses a person's own login (DISCORD_TOKEN): Discord counts a script on
// a user's token as a self-bot and flags the account. Safe to re-run: files already saved aren't fetched.
//   node scripts/fetch-discord-expressions.js [--no-read]

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DATA, RAW } = require('./lib/paths');
const config = require('./lib/config');

let envDir = DATA;
while (!fs.existsSync(path.join(envDir, '.env')) && path.dirname(envDir) !== envDir) envDir = path.dirname(envDir);
const envText = fs.existsSync(path.join(envDir, '.env')) ? fs.readFileSync(path.join(envDir, '.env'), 'utf8') : '';
const BOT = (envText.match(/^DISCORD_BOT_TOKEN=(.*)$/m) || [])[1]?.trim();
if (!BOT) { console.error('DISCORD_BOT_TOKEN not found in .env (a bot invited to the servers; a person\'s own token is not used)'); process.exit(1); }
const TOKEN = `Bot ${BOT}`;

const SERVERS = ((config.discord || {}).expressionServers || []).map(String);
if (!SERVERS.length) { console.error('No servers listed: add discord.expressionServers (server ids) to soul-dox.config.js'); process.exit(1); }

const API = 'https://discord.com/api/v10';
const OUT = path.join(RAW, 'discord', 'expressions');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snowflakeTime = (id) => new Date(Number((BigInt(id) >> 22n) + 1420070400000n)).toISOString();
const who = (u) => (u ? { username: u.username, global_name: u.global_name || null } : null);

async function get(url, json = true) {
  for (let tries = 0; tries < 6; tries++) {
    const res = await fetch(url, url.startsWith(API) ? { headers: { Authorization: TOKEN } } : {});
    if (res.status === 429) { const b = await res.json().catch(() => ({})); await sleep((b.retry_after || 2) * 1000 + 250); continue; }
    if (!res.ok) return { error: res.status };
    return json ? res.json() : res;
  }
  return { error: 429 };
}

async function save(file, url) {
  if (fs.existsSync(file)) return true;
  const res = await get(url, false);
  if (res.error) { console.log(`    couldn't fetch ${path.basename(file)} (HTTP ${res.error})`); return false; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  await sleep(150);
  return true;
}

(async () => {
  const today = new Date().toISOString().slice(0, 10);
  const guilds = await get(`${API}/users/@me/guilds`);
  if (guilds.error) { console.error(`Couldn't list servers (HTTP ${guilds.error}); the token may have expired`); process.exit(1); }
  const names = new Map(guilds.map((g) => [g.id, g.name]));

  for (const gid of SERVERS) {
    if (!names.has(gid)) { const known = path.join(OUT, gid, 'expressions.json'); console.log(`${fs.existsSync(known) ? JSON.parse(fs.readFileSync(known, 'utf8')).server : gid}: the bot isn't in this server, skipped`); continue; }
    const dir = path.join(OUT, gid);
    const metaFile = path.join(dir, 'expressions.json');
    const before = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')).items : [];
    const items = [];

    await sleep(800);
    const sounds = await get(`${API}/guilds/${gid}/soundboard-sounds`);
    for (const s of sounds.items || []) {
      const rel = path.join('sounds', `${s.sound_id}.mp3`);
      const existing = ['.mp3', '.ogg'].map((e) => path.join('sounds', s.sound_id + e)).find((f) => fs.existsSync(path.join(dir, f)));
      let file = existing;
      if (!file) {
        const res = await get(`https://cdn.discordapp.com/soundboard-sounds/${s.sound_id}`, false);
        if (!res.error) {
          file = (res.headers.get('content-type') || '').includes('ogg') ? rel.replace(/\.mp3$/, '.ogg') : rel;
          fs.mkdirSync(path.join(dir, 'sounds'), { recursive: true });
          fs.writeFileSync(path.join(dir, file), Buffer.from(await res.arrayBuffer()));
          await sleep(150);
        }
      }
      items.push({ kind: 'sound', id: s.sound_id, name: s.name, added: snowflakeTime(s.sound_id), user: who(s.user),
        emoji: s.emoji_name || null, emoji_id: s.emoji_id || null, volume: s.volume, file: file ? file.replace(/\\/g, '/') : null });
    }

    await sleep(800);
    const emojis = await get(`${API}/guilds/${gid}/emojis`);
    for (const e of Array.isArray(emojis) ? emojis : []) {
      const file = `emojis/${e.id}.${e.animated ? 'gif' : 'png'}`;
      const ok = await save(path.join(dir, file), `https://cdn.discordapp.com/emojis/${e.id}.${e.animated ? 'gif' : 'png'}`);
      items.push({ kind: 'emoji', id: e.id, name: e.name, added: snowflakeTime(e.id), user: who(e.user), animated: !!e.animated, file: ok ? file : null });
    }

    await sleep(800);
    const stickers = await get(`${API}/guilds/${gid}/stickers`);
    for (const s of Array.isArray(stickers) ? stickers : []) {
      const ext = { 1: 'png', 2: 'png', 3: 'json', 4: 'gif' }[s.format_type] || 'png';
      const file = `stickers/${s.id}.${ext}`;
      const host = ext === 'gif' ? 'https://media.discordapp.net' : 'https://cdn.discordapp.com';
      const ok = await save(path.join(dir, file), `${host}/stickers/${s.id}.${ext}`);
      items.push({ kind: 'sticker', id: s.id, name: s.name, added: snowflakeTime(s.id), user: who(s.user),
        description: s.description || null, emoji: s.tags || null, file: ok ? file : null });
    }

    // what earlier fetches had and this one lacks: kept, with the day it was first missed
    const now = new Set(items.map((i) => `${i.kind}:${i.id}`));
    const failed = new Set([['sound', sounds], ['emoji', emojis], ['sticker', stickers]].filter(([, x]) => x.error).map(([k]) => k));
    for (const old of before) {
      if (failed.has(old.kind)) items.push(old);   // a list Discord wouldn't give says nothing about what's gone
      else if (now.has(`${old.kind}:${old.id}`)) {
        const cur = items.find((i) => i.kind === old.kind && i.id === old.id);
        if (!cur.user && old.user) cur.user = old.user;   // keep an uploader learned while permissions allowed it
      } else items.push({ ...old, gone: old.gone || today });
    }
    items.sort((a, b) => a.added.localeCompare(b.added) || a.kind.localeCompare(b.kind));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(metaFile, JSON.stringify({ server: names.get(gid), server_id: gid, fetched: today, items }, null, 2));
    const count = (k) => items.filter((i) => i.kind === k && !i.gone).length;
    const errs = [sounds, emojis, stickers].filter((x) => x.error).map((x) => `HTTP ${x.error}`);
    console.log(`${names.get(gid)}: ${count('sound')} sounds, ${count('emoji')} emojis, ${count('sticker')} stickers${errs.length ? ` (errors: ${errs.join(', ')})` : ''}`);
  }

  if (!process.argv.includes('--no-read')) {
    spawnSync(process.execPath, [path.join(__dirname, 'run-source.js'), 'discord-expressions'], { stdio: 'inherit' });
  }
})();
