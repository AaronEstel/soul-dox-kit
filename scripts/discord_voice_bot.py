#!/usr/bin/env python3
"""Logs who is in the voice channels of the servers a Discord bot has been invited to.

Discord keeps no record of calls, even for moderators, but tells a bot each time someone joins, leaves or moves
between voice channels, mutes, deafens, starts a stream or turns their camera on. This writes each such change as
a JSON line to <log dir>/YYYY-MM.jsonl (UTC months), and on every (re)connect a "present" line for everyone
already in a channel, so a gap while the bot was down shows as one. The kit's fetch-discord-voice-log.js copies
the files into _raw/discord/voice-log/ and sources/discord-voice-log.js turns them into day lines.

Needs only the non-privileged Guilds and Guild Voice States intents, and the bot invited with View Channels.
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


intents = discord.Intents.none()
intents.guilds = True
intents.voice_states = True
client = discord.Client(intents=intents)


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
    write({'type': 'start', 'guilds': [{'guild_id': str(g.id), 'guild': g.name} for g in client.guilds]})
    for g in client.guilds:
        snapshot(g)
    print(f'logging voice in {len(client.guilds)} servers to {LOG_DIR}', flush=True)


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
    print(f'joined {g.name}', flush=True)


@client.event
async def on_guild_remove(g):
    write({'type': 'guild_remove', 'guild_id': str(g.id), 'guild': g.name})


client.run(TOKEN, log_handler=None)
