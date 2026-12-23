#!/usr/bin/env python3
"""Logs who is in the voice channels of the servers a Discord bot has been invited to.

Discord keeps no record of calls, even for moderators, but tells a bot each time someone joins, leaves or moves
between voice channels, mutes, deafens, starts a stream or turns their camera on. This writes each such change as
a JSON line to <log dir>/YYYY-MM.jsonl (UTC months), and on every (re)connect a "present" line for everyone
already in a channel, so a gap while the bot was down shows as one. The kit's fetch-discord-voice-log.js copies
the files into _raw/discord/voice-log/ and sources/discord-voice-log.js turns them into day lines.

Needs only the non-privileged Guilds and Guild Voice States intents, and the bot invited with View Channels.

It also logs the messages of those servers' channels, once the bot's owner has switched on "Message Content
Intent" for it (discord.com/developers → the application → Bot): each message, and each edit of one, as a JSON
line in <log dir>/messages/YYYY-MM.jsonl, in the shape the kit's Discord readers use. On start it catches up on
what was said while it was down (the last 30 days, the first time it sees a channel), where it may read the
history. Without the intent it logs voice only, and looks every half hour whether the intent has been switched
on, restarting itself (the cron line brings it back) when it has. It never posts, reacts or reads DMs.
  DISCORD_BOT_TOKEN   in ~/.config/souldox/discord-bot.env (or the environment)
  log dir             ~/.local/share/souldox/discord-voice (or DISCORD_VOICE_LOG)

  pip install discord.py
  python discord_voice_bot.py
"""
import asyncio
import datetime
import json
import os
import pathlib
import sys

import discord

ENV = pathlib.Path.home() / '.config' / 'souldox' / 'discord-bot.env'
if ENV.exists():
    for line in ENV.read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            k, v = line.split('=', 1)
            os.environ.setdefault(k.strip(), v.strip())
TOKEN = os.environ.get('DISCORD_BOT_TOKEN')
if not TOKEN:
    sys.exit(f'DISCORD_BOT_TOKEN not set (put it in {ENV})')
LOG_DIR = pathlib.Path(os.environ.get('DISCORD_VOICE_LOG') or pathlib.Path.home() / '.local' / 'share' / 'souldox' / 'discord-voice')
LOG_DIR.mkdir(parents=True, exist_ok=True)


def write(event):
    now = datetime.datetime.now(datetime.timezone.utc)
    event = {'at': now.isoformat(timespec='milliseconds').replace('+00:00', 'Z'), **event}
    with open(LOG_DIR / f'{now:%Y-%m}.jsonl', 'a', encoding='utf-8') as f:
        f.write(json.dumps(event, ensure_ascii=False) + '\n')


def who(m):
    return {'user_id': str(m.id), 'username': m.name, 'display': m.display_name, 'bot': m.bot}


def chan(c):
    return {'channel_id': str(c.id), 'channel': c.name} if c else {'channel_id': None, 'channel': None}


def flags(v):
    return {'mute': bool(v.self_mute or v.mute), 'deaf': bool(v.self_deaf or v.deaf), 'stream': bool(v.self_stream), 'video': bool(v.self_video)}


def message_content_allowed():
    """Whether the application has the Message Content intent (its flags say so)."""
    import urllib.request
    req = urllib.request.Request('https://discord.com/api/v10/applications/@me', headers={'Authorization': f'Bot {TOKEN}', 'User-Agent': 'DiscordBot (souldox, 1.0)'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return bool(json.load(r).get('flags', 0) & ((1 << 18) | (1 << 19)))
    except Exception:
        return False


MESSAGES = message_content_allowed()
MSG_DIR = LOG_DIR / 'messages'
MSG_STATE = MSG_DIR / 'state.json'   # channel id -> the newest message logged
last_seen = {}
if MESSAGES:
    MSG_DIR.mkdir(parents=True, exist_ok=True)
    try:
        last_seen = json.loads(MSG_STATE.read_text())
    except Exception:
        last_seen = {}

intents = discord.Intents.none()
intents.guilds = True
intents.voice_states = True
if MESSAGES:
    intents.guild_messages = True
    intents.message_content = True
client = discord.Client(intents=intents)


def log_message(m):
    c, g = m.channel, m.guild
    kind = 'Default' if m.type is discord.MessageType.default else 'Reply' if m.type is discord.MessageType.reply else ''.join(p.capitalize() for p in m.type.name.split('_'))
    row = {'via': 'bot', 'guild': {'id': str(g.id), 'name': g.name},
           'channel': {'id': str(c.id), 'name': getattr(c, 'name', None), 'type': 'GuildVoiceChat' if isinstance(c, (discord.VoiceChannel, discord.StageChannel)) else 'GuildTextChat'},
           'message': {'id': str(m.id), 'type': kind, 'timestamp': m.created_at.isoformat(), 'timestampEdited': m.edited_at.isoformat() if m.edited_at else None,
                       'content': m.content, 'author': {'id': str(m.author.id), 'name': m.author.name, 'nickname': m.author.display_name, 'isBot': m.author.bot},
                       'attachments': [{'id': str(a.id), 'url': a.url, 'fileName': a.filename} for a in m.attachments],
                       'stickers': [{'id': str(s.id), 'name': s.name} for s in m.stickers],
                       'embeds': [{'title': e.title, 'url': e.url} for e in m.embeds],
                       'reference': {'messageId': str(m.reference.message_id)} if m.reference and m.reference.message_id else None}}
    with open(MSG_DIR / f'{m.created_at:%Y-%m}.jsonl', 'a', encoding='utf-8') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')
    if m.id > int(last_seen.get(str(c.id), 0)):
        last_seen[str(c.id)] = str(m.id)


def save_seen():
    MSG_STATE.write_text(json.dumps(last_seen))


async def catch_up(g):
    # what was said while the bot was down; a channel never seen before, from 30 days back
    start = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=30)
    for c in list(g.text_channels) + list(g.voice_channels) + list(g.threads):
        after = discord.Object(id=int(last_seen[str(c.id)])) if str(c.id) in last_seen else start
        try:
            async for m in c.history(limit=None, after=after, oldest_first=True):
                log_message(m)
        except (discord.Forbidden, discord.HTTPException):
            continue   # a channel it may not read
        save_seen()


async def watch_for_intent():
    while True:
        await asyncio.sleep(1800)
        if await asyncio.get_running_loop().run_in_executor(None, message_content_allowed):
            print('Message Content intent is on now: restarting to log messages', flush=True)
            os._exit(0)


async def heartbeat():
    # while anyone is in a channel, an "alive" line every 5 minutes bounds a call the bot was down for
    while True:
        await asyncio.sleep(300)
        if any(c.voice_states for g in client.guilds for c in list(g.voice_channels) + list(g.stage_channels)):
            write({'type': 'alive'})

beat = None


@client.event
async def on_ready():
    global beat
    if beat is None:
        beat = asyncio.get_running_loop().create_task(heartbeat())
    first = beat_started()
    write({'type': 'start', 'messages': MESSAGES, 'guilds': [{'guild_id': str(g.id), 'guild': g.name} for g in client.guilds]})
    for g in client.guilds:
        snapshot(g)
    print(f'logging voice{" and messages" if MESSAGES else ""} in {len(client.guilds)} servers to {LOG_DIR}', flush=True)
    if first and not MESSAGES:
        asyncio.get_running_loop().create_task(watch_for_intent())
    if MESSAGES:
        for g in client.guilds:
            await catch_up(g)


started = False


def beat_started():
    global started
    was, started = started, True
    return not was


@client.event
async def on_message(m):
    if MESSAGES and m.guild:
        log_message(m)
        save_seen()


@client.event
async def on_message_edit(before, after):
    if MESSAGES and after.guild:
        log_message(after)   # the later line of a message stands


def snapshot(g):
    # a "present" line for everyone already in a voice channel
    for c in list(g.voice_channels) + list(g.stage_channels):
        for m, v in c.voice_states.items():
            member = g.get_member(m)
            person = who(member) if member else {'user_id': str(m), 'username': None, 'display': None, 'bot': False}
            write({'type': 'present', 'guild_id': str(g.id), 'guild': g.name, **chan(c), **person, **flags(v)})


@client.event
async def on_voice_state_update(member, before, after):
    g = member.guild
    if before.channel is None and after.channel is not None:
        kind, extra = 'join', chan(after.channel)
    elif after.channel is None and before.channel is not None:
        kind, extra = 'leave', chan(before.channel)
    elif before.channel and after.channel and before.channel.id != after.channel.id:
        kind, extra = 'move', {**chan(after.channel), 'from_channel_id': str(before.channel.id), 'from_channel': before.channel.name}
    else:
        if flags(before) == flags(after):
            return
        kind, extra = 'state', chan(after.channel)
    write({'type': kind, 'guild_id': str(g.id), 'guild': g.name, **extra, **who(member), **flags(after)})


@client.event
async def on_guild_join(g):
    write({'type': 'guild_join', 'guild_id': str(g.id), 'guild': g.name})
    snapshot(g)
    if MESSAGES:
        await catch_up(g)
    print(f'joined {g.name}', flush=True)


@client.event
async def on_guild_remove(g):
    write({'type': 'guild_remove', 'guild_id': str(g.id), 'guild': g.name})


client.run(TOKEN, log_handler=None)
