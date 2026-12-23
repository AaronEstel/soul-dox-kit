#!/usr/bin/env python3
"""Telegram messages since the last export, through Telegram's own API (which it offers for exactly this: your
own client for your own account). Run by scripts/fetch-telegram.js, which gives it the folders and the keys.

It only reads. For each private chat and private group it asks for the messages newer than the newest one it has
(from Telegram Desktop's export in <telegram dir>/result.json, or its own earlier runs) and adds them to
<telegram dir>/api/result.json in the export's own shape, so sources/telegram.js reads both alike. Photos, voice
and video messages and stickers are saved beside it; other files are named but not downloaded. Channels, public
groups and bots are left out. Reactions and edits made later to messages already saved are not seen.

  python fetch_telegram.py <telegram dir> <session file> --auth    sign in once (phone number, the code Telegram
                                                                   sends, and the two-step password if set)
  python fetch_telegram.py <telegram dir> <session file> [--dry]

Needs TELEGRAM_API_ID and TELEGRAM_API_HASH in the environment (my.telegram.org → API development tools), and
`pip install telethon`.
"""
import asyncio
import datetime
import json
import os
import pathlib
import sys

try:
    from telethon import TelegramClient, helpers, types
except ImportError:
    sys.exit('Telethon is not installed: pip install telethon')

MAX_FILE = 25 * 1024 * 1024   # voice and video messages past this are named, not downloaded
SERVICE = 777000              # Telegram's own notifications (login codes)


def name_of(entity):
    if entity is None:
        return None
    if isinstance(entity, types.User):
        return ' '.join(x for x in [entity.first_name, entity.last_name] if x) or None
    return getattr(entity, 'title', None)


def local_iso(dt):
    return dt.astimezone().replace(tzinfo=None).isoformat(timespec='seconds')


def text_of(msg):
    """The export's form: a plain string, or a list of strings and {type, text, href} pieces when there are links."""
    raw = msg.message or ''
    links = [e for e in (msg.entities or []) if isinstance(e, types.MessageEntityTextUrl)]
    if not links:
        return raw
    s = helpers.add_surrogate(raw)   # entity offsets count UTF-16 units
    out, at = [], 0
    for e in sorted(links, key=lambda e: e.offset):
        if e.offset > at:
            out.append(helpers.del_surrogate(s[at:e.offset]))
        out.append({'type': 'text_link', 'text': helpers.del_surrogate(s[e.offset:e.offset + e.length]), 'href': e.url})
        at = e.offset + e.length
    if at < len(s):
        out.append(helpers.del_surrogate(s[at:]))
    return out


def media_kind(msg):
    """-> (media_type or 'photo' or None, extension, whether to download it)"""
    if msg.photo:
        return 'photo', '.jpg', True
    d = msg.document
    if not d:
        return None, '', False
    small = (d.size or 0) <= MAX_FILE
    if msg.sticker:
        return 'sticker', (msg.file.ext or '.webp'), True
    if msg.voice:
        return 'voice_message', (msg.file.ext or '.ogg'), small
    if msg.video_note:
        return 'video_message', (msg.file.ext or '.mp4'), small
    if msg.gif:
        return 'animation', (msg.file.ext or '.mp4'), False
    if msg.video:
        return 'video_file', (msg.file.ext or '.mp4'), False
    return 'file', (msg.file.ext or ''), False


async def to_export(client, msg, chat_dir, rel_dir, names, dry):
    """A Telethon message as Telegram Desktop's JSON export writes one, or None for service messages not kept."""
    base = {'id': msg.id, 'date': local_iso(msg.date), 'date_unixtime': str(int(msg.date.timestamp()))}

    async def who(peer):
        if peer is None:
            return None, None
        uid = getattr(peer, 'user_id', None) or getattr(peer, 'channel_id', None) or getattr(peer, 'chat_id', None)
        if uid not in names:
            try:
                names[uid] = name_of(await client.get_entity(peer))
            except Exception:
                names[uid] = None
        return names[uid], f"{'user' if getattr(peer, 'user_id', None) else 'channel'}{uid}"

    # who sent it: Telethon works this out (in a private chat an incoming message names no sender of its own)
    try:
        s = msg.sender or await msg.get_sender()
    except Exception:
        s = None
    sender, sender_id = name_of(s), (f'user{msg.sender_id}' if msg.sender_id else None)
    if isinstance(msg, types.MessageService):
        a = msg.action
        if isinstance(a, types.MessageActionPhoneCall):
            reason = {types.PhoneCallDiscardReasonMissed: 'missed', types.PhoneCallDiscardReasonBusy: 'busy',
                      types.PhoneCallDiscardReasonHangup: 'hangup', types.PhoneCallDiscardReasonDisconnect: 'disconnect'}.get(type(a.reason))
            out = {**base, 'type': 'service', 'actor': sender, 'actor_id': sender_id, 'action': 'phone_call'}
            if a.duration:
                out['duration_seconds'] = a.duration
            if reason:
                out['discard_reason'] = reason
            return out
        if isinstance(a, types.MessageActionContactSignUp):
            return {**base, 'type': 'service', 'actor': sender, 'actor_id': sender_id, 'action': 'joined_telegram'}
        return None

    out = {**base, 'type': 'message', 'from': sender, 'from_id': sender_id, 'text': text_of(msg)}
    if msg.edit_date:
        out['edited'] = local_iso(msg.edit_date)
        out['edited_unixtime'] = str(int(msg.edit_date.timestamp()))
    if msg.reply_to and getattr(msg.reply_to, 'reply_to_msg_id', None):
        out['reply_to_message_id'] = msg.reply_to.reply_to_msg_id
    if msg.fwd_from:
        fwd, _ = await who(msg.fwd_from.from_id)
        out['forwarded_from'] = fwd or msg.fwd_from.from_name or 'someone'
    if msg.poll:
        q = msg.poll.poll.question
        out['poll'] = {'question': getattr(q, 'text', q)}
    if msg.geo:
        out['location_information'] = {}

    kind, ext, fetch = media_kind(msg)
    if kind:
        folder = {'photo': 'photos', 'sticker': 'stickers', 'voice_message': 'voice_messages', 'video_message': 'round_video_messages'}.get(kind, 'files')
        rel = f'{rel_dir}/{folder}/{msg.id}{ext}'
        saved = '(File not included. Change data exporting settings to download.)'
        if fetch and not dry:
            target = chat_dir / folder / f'{msg.id}{ext}'
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                if target.exists() or await client.download_media(msg, file=str(target)):
                    saved = rel
            except Exception as e:   # a file that has expired or can't be had: the message still counts
                print(f'  message {msg.id}: media not saved ({type(e).__name__})')
        if kind == 'photo':
            out['photo'] = saved
        else:
            out['file'] = saved
            if kind != 'file':
                out['media_type'] = kind
            if msg.file and msg.file.name:
                out['file_name'] = msg.file.name
            if kind == 'sticker' and msg.file and msg.file.emoji:
                out['sticker_emoji'] = msg.file.emoji
            if msg.file and msg.file.duration:
                out['duration_seconds'] = int(msg.file.duration)

    rx = msg.reactions
    if rx and rx.results:
        recent = {}
        for r in (rx.recent_reactions or []):
            emo = getattr(r.reaction, 'emoticon', None)
            n, nid = await who(r.peer_id)
            recent.setdefault(emo, []).append({'from': n, 'from_id': nid, 'date': local_iso(r.date)})
        out['reactions'] = [{'type': 'emoji' if getattr(r.reaction, 'emoticon', None) else 'custom_emoji', 'count': r.count,
                             **({'emoji': r.reaction.emoticon} if getattr(r.reaction, 'emoticon', None) else {}),
                             'recent': recent.get(getattr(r.reaction, 'emoticon', None), [])} for r in rx.results]
    return out


async def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if len(args) < 2:
        sys.exit(__doc__)
    root, session = pathlib.Path(args[0]), args[1]
    dry, auth = '--dry' in sys.argv, '--auth' in sys.argv
    api_id, api_hash = os.environ.get('TELEGRAM_API_ID'), os.environ.get('TELEGRAM_API_HASH')
    if not api_id or not api_hash:
        sys.exit('TELEGRAM_API_ID and TELEGRAM_API_HASH are needed in .env (my.telegram.org → API development tools)')

    client = TelegramClient(session, int(api_id), api_hash)
    if auth:
        await client.start()   # asks for the phone number, the code and the two-step password
        me = await client.get_me()
        print(f'Signed in as {name_of(me)}; the session is kept in {session}.session (it is a login: keep it private)')
        await client.disconnect()
        return
    await client.connect()
    if not await client.is_user_authorized():
        sys.exit('not signed in to Telegram yet: node scripts/fetch-telegram.js --auth')

    # the newest message of each chat already had: the Desktop export's, then this script's own file
    api_file = root / 'api' / 'result.json'
    mine = json.loads(api_file.read_text('utf8')) if api_file.exists() else {'chats': {'list': []}}
    chats = {c['id']: c for c in mine['chats']['list']}
    newest = {cid: max((m['id'] for m in c['messages']), default=0) for cid, c in chats.items()}
    export = root / 'result.json'
    exported = set()
    if export.exists():
        for c in json.loads(export.read_text('utf8')).get('chats', {}).get('list', []):
            exported.add(c['id'])
            newest[c['id']] = max(newest.get(c['id'], 0), max((m['id'] for m in c.get('messages', [])), default=0))

    names, added, touched = {}, 0, []
    async for d in client.iter_dialogs():
        e = d.entity
        if isinstance(e, types.User):
            if e.bot or e.id == SERVICE:
                continue
            kind = 'saved_messages' if e.is_self else 'personal_chat'
        elif isinstance(e, types.Chat):
            kind = 'private_group'
        elif isinstance(e, types.Channel) and e.megagroup and not e.username:
            kind = 'private_supergroup'
        else:
            continue
        last = newest.get(e.id, 0)
        if d.message is None or d.message.id <= last:
            continue
        # a chat neither the export nor an earlier run has is read from its start
        got = []
        async for msg in client.iter_messages(e, min_id=last, reverse=True, wait_time=1):
            row = await to_export(client, msg, root / 'api' / 'chats' / f'chat_{e.id}', f'chats/chat_{e.id}', names, dry)
            if row:
                got.append(row)
        if not got:
            continue
        chat = chats.setdefault(e.id, {'name': name_of(e), 'type': kind, 'id': e.id, 'messages': []})
        chat['name'] = name_of(e) or chat['name']
        chat['messages'].extend(got)
        added += len(got)
        touched.append(f"{chat['name'] or 'deleted account'} {len(got)}")
        await asyncio.sleep(1)
    await client.disconnect()

    if dry:
        print(f"Telegram: {added} new messages in {len(touched)} chats ({', '.join(touched[:8])}); nothing was saved (--dry)")
        return
    if added:
        mine['chats']['list'] = list(chats.values())
        mine['fetched'] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
        api_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = api_file.with_suffix('.tmp')
        tmp.write_text(json.dumps(mine, ensure_ascii=False, indent=1), 'utf8')
        tmp.replace(api_file)
    print(f"Telegram: {added} new messages in {len(touched)} chats{' (' + ', '.join(touched[:8]) + ')' if touched else ''}")


if __name__ == '__main__':
    asyncio.run(main())
