#!/usr/bin/env python3
"""
Sends Immich photos to the owner's DeviantArt Sta.sh (private drafts) when they're tagged for it, on the machine that
runs Immich's jobs (cron, every few minutes). Publishing stays a step taken on DeviantArt itself. Tag a photo in Immich:

  Post/DeviantArt           upload to Sta.sh unless it looks like something already in the gallery
  Post/DeviantArt/anyway    upload to Sta.sh even if it looks like something already posted

Before uploading, the image is compared with every deviation in the owner's gallery: a 16×16 color copy of each
gallery thumbnail is cached locally, and the mean difference per color channel (0-255) says how alike two images are.
DeviantArt re-encodes uploads, so files never match byte for byte, but a resized or recompressed copy of the same
picture stays within a few points, while different pictures with the same layout (one centered figure, say) are far
apart; an 8×8 outline hash, used at first, couldn't tell those apart. The trigger tag comes off and one of these goes on:

  Posted/DeviantArt/stash          in Sta.sh, ready to finish and publish on the site
  Posted/DeviantArt/already-there  a gallery deviation looks the same (its link is in the souldox record)
  Posted/DeviantArt/maybe-there    a deviation looks close; tag Post/DeviantArt/anyway to upload regardless
  Posted/DeviantArt/failed         see deviantart.log

The draft's title comes from the recognized characters, else the caption's first words, else the file name; its tags
from the characters, the caption's tags and the tagger's. The tagger's rating and whether the image is tagged AI are
saved with the result, to set the mature and AI flags when publishing. What happened is kept in the asset's
"souldox" metadata under "deviantart".

  python3 immich_deviantart.py [--dry] [--refresh-gallery] [--recheck]

--refresh-gallery re-reads the whole gallery (filling in any deviation the cache lacks); --recheck compares the photos
already marked already-there or maybe-there again and puts the ones that no longer match back in line to upload.

Config in ~/.config/souldox/: immich.env (IMMICH_URL, IMMICH_API_KEY: asset read/download, metadata read/update, tag
read/create/asset), deviantart.env (DA_CLIENT_ID, DA_CLIENT_SECRET) and deviantart-token.json (from the kit's
deviantart-auth.js with scope "basic browse gallery stash"; kept fresh here, so run this at least monthly).
"""
import argparse, fcntl, io, json, os, re, sqlite3, sys, time, urllib.error, urllib.parse, urllib.request, uuid
from pathlib import Path

STATE = Path(os.environ.get('SOULDOX_STATE', Path.home() / '.local/share/souldox'))
CONF = Path.home() / '.config/souldox'
TRIGGERS = {'Post/DeviantArt': 'stash', 'Post/DeviantArt/anyway': 'anyway'}
RESULTS = ('stash', 'already-there', 'maybe-there', 'failed')
SAME, CLOSE = 6.0, 12.0        # mean channel difference of the 16×16 color copies: the same picture / worth a look
COUNT_TAG = re.compile(r'^(\d\+?(girl|boy|other|koma)s?|solo|solo focus|multiple (girls|boys|others)|no humans|rating:.*|google-photos|realistic|photorealistic)$')
DA = 'https://www.deviantart.com'

def log(msg):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    with open(STATE / 'deviantart.log', 'a', encoding='utf-8') as f: f.write(line + '\n')

def read_env(p):
    out = {}
    if p.exists():
        for l in p.read_text().splitlines():
            if '=' in l and not l.lstrip().startswith('#'): k, v = l.split('=', 1); out[k.strip()] = v.strip().strip('"')
    return out

ienv, denv = read_env(CONF / 'immich.env'), read_env(CONF / 'deviantart.env')
URL = (os.environ.get('IMMICH_URL') or ienv.get('IMMICH_URL') or 'http://localhost:2283').rstrip('/')
KEY = os.environ.get('IMMICH_API_KEY') or ienv.get('IMMICH_API_KEY')

def request(url, method='GET', body=None, headers=None, raw=False, tries=4):
    for i in range(tries):
        req = urllib.request.Request(url, method=method, data=body, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                d = r.read()
                return r.status, (d if raw else (json.loads(d) if d else None))
        except urllib.error.HTTPError as e:
            d = e.read()
            if (e.code == 429 or e.code >= 500) and i < tries - 1: time.sleep(10 * (i + 1)); continue
            try: return e.code, json.loads(d)
            except ValueError: return e.code, d[:300]
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if i == tries - 1: raise
            time.sleep(5 * (i + 1))

def immich(method, path, body=None, raw=False):
    return request(URL + path, method, json.dumps(body).encode() if body is not None else None,
                   {'x-api-key': KEY, 'Content-Type': 'application/json', 'Accept': 'application/json'}, raw)

# ---- DeviantArt ---------------------------------------------------------------------------------------------------

class DeviantArt:
    def __init__(self):
        self.file = CONF / 'deviantart-token.json'
        self.tok = json.loads(self.file.read_text())

    def token(self):
        if self.tok.get('expires_at', 0) > time.time() * 1000 + 120_000: return self.tok['access_token']
        body = urllib.parse.urlencode({'grant_type': 'refresh_token', 'client_id': denv['DA_CLIENT_ID'], 'client_secret': denv['DA_CLIENT_SECRET'],
                                       'refresh_token': self.tok['refresh_token']}).encode()
        s, t = request(f'{DA}/oauth2/token', 'POST', body, {'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'SoulDox/1.0'})
        if s != 200 or not isinstance(t, dict) or 'access_token' not in t:
            raise RuntimeError(f'DeviantArt token refresh failed ({s}); run deviantart-auth.js again')
        t['expires_at'] = time.time() * 1000 + t['expires_in'] * 1000
        t['_scope'] = self.tok.get('_scope')
        self.tok = t
        tmp = self.file.with_suffix('.tmp'); tmp.write_text(json.dumps(t)); os.chmod(tmp, 0o600); tmp.replace(self.file)
        return t['access_token']

    def get(self, path, **params):
        return request(f'{DA}/api/v1/oauth2{path}?{urllib.parse.urlencode(params)}', headers={'Authorization': f'Bearer {self.token()}', 'User-Agent': 'SoulDox/1.0'})

    def stash_submit(self, title, tags, name, data, mime):
        """Sta.sh upload (multipart/form-data); the item stays private until published on the site."""
        b = uuid.uuid4().hex
        parts = [f'--{b}\r\nContent-Disposition: form-data; name="title"\r\n\r\n{title}\r\n'.encode()]
        parts += [f'--{b}\r\nContent-Disposition: form-data; name="tags[]"\r\n\r\n{t}\r\n'.encode() for t in tags]
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\nContent-Type: {mime}\r\n\r\n'.encode() + data + b'\r\n')
        parts.append(f'--{b}--\r\n'.encode())
        return request(f'{DA}/api/v1/oauth2/stash/submit', 'POST', b''.join(parts),
                       {'Authorization': f'Bearer {self.token()}', 'Content-Type': f'multipart/form-data; boundary={b}', 'User-Agent': 'SoulDox/1.0'}, tries=2)

def signature(data):
    """(16×16 RGB bytes, aspect ratio) of an image."""
    from PIL import Image
    im = Image.open(io.BytesIO(data))
    w, h = im.size
    return im.convert('RGB').resize((16, 16), Image.BOX).tobytes(), (w / h if h else 1)

def difference(a, b):
    """Mean difference per color channel, 0 (identical) to 255."""
    return sum(abs(x - y) for x, y in zip(a, b)) / len(a)

def gallery_src(d):
    """A thumbnail with the deviation's own proportions (some thumbnails are square crops), else the preview."""
    c = d.get('content') or d.get('preview') or {}
    want = c['width'] / c['height'] if c.get('width') and c.get('height') else None
    for t in sorted(d.get('thumbs') or [], key=lambda t: t.get('height', 0)):
        if t.get('height', 0) >= 150 and t.get('width') and (want is None or abs(t['width'] / t['height'] - want) < 0.02 * want): return t['src']
    return (d.get('preview') or d.get('content') or {}).get('src')

def refresh_gallery(da, db, full=False):
    """Signatures of the owner's deviations; newest first, stopping at the first one already known, or, with full,
    going through the whole gallery and filling in every deviation that has no signature yet."""
    have = {r[0] for r in db.execute('select id from gallery where thumb is not null')}
    s, me = da.get('/user/whoami')
    if s != 200: raise RuntimeError(f'whoami → {s} {me}')
    offset, added = 0, 0
    while offset is not None:
        s, j = da.get('/gallery/all', username=me['username'], offset=offset, limit=24, mature_content='true')
        if s != 200: raise RuntimeError(f'gallery → {s} {j}')
        stop = False
        for d in j.get('results', []):
            if d['deviationid'] in have:
                if not full: stop = True; break
                continue
            src = gallery_src(d)
            if not src: continue
            s2, img = request(src, raw=True, headers={'User-Agent': 'SoulDox/1.0'})
            if s2 != 200: continue
            try: thumb, ar = signature(img)
            except Exception: continue
            db.execute('insert or replace into gallery (id, url, title, hash, ar, thumb) values (?,?,?,?,?,?)', (d['deviationid'], d.get('url'), d.get('title'), '', ar, thumb))
            added += 1
        db.commit()
        offset = None if stop or not j.get('has_more') else j.get('next_offset')
    log(f'gallery: {added} deviations added ({len(have) + added} known)')

def closest(db, thumb, ar):
    best = None
    for url, title, t, a in db.execute('select url, title, thumb, ar from gallery where thumb is not null'):
        if abs(a - ar) > 0.06 * max(a, ar): continue
        d = difference(thumb, t)
        if best is None or d < best[0]: best = (round(d, 1), url, title)
    return best

# ---- Immich -------------------------------------------------------------------------------------------------------

def tag_ids(names):
    s, tags = immich('PUT', '/api/tags', {'tags': names})
    if s != 200: raise RuntimeError(f'tag upsert → {s} {tags}')
    return {t['value']: t['id'] for t in tags}

def tagged(tag_id):
    page, out = 1, []
    while page:
        s, j = immich('POST', '/api/search/metadata', {'tagIds': [tag_id], 'page': page, 'size': 200})
        if s != 200: raise RuntimeError(f'search → {s} {j}')
        out += [a for a in j['assets']['items'] if not a.get('isTrashed')]
        page = int(j['assets']['nextPage']) if j['assets'].get('nextPage') else 0
    return out

def record(asset_id):
    s, meta = immich('GET', f'/api/assets/{asset_id}/metadata')
    return next((m['value'] for m in (meta or []) if isinstance(m, dict) and m.get('key') == 'souldox'), {}) if s == 200 else {}

def da_tag(t): return re.sub(r'[^A-Za-z0-9_]', '', t.replace(' ', '_'))[:50]

def draft_details(asset, rec, tags):
    chars = [c.replace('_', ' ').title() for c in rec.get('characters') or []] + [t[10:] for t in tags if t.startswith('Character/')]
    chars = list(dict.fromkeys(chars))
    cap = (rec.get('caption') or '').strip()
    stem = re.sub(r'[_-]+', ' ', os.path.splitext(asset.get('originalFileName') or 'Untitled')[0]).strip()
    title = (' & '.join(chars[:3]) if chars else (re.split(r'[.,;:]', cap)[0] if cap else stem))[:50].strip() or 'Untitled'
    words = chars + list(rec.get('tags') or []) + [t for t in tags if '/' not in t and not COUNT_TAG.match(t)]
    return title, list(dict.fromkeys(x for x in (da_tag(w) for w in words) if len(x) >= 2))[:25]

def original(asset):
    s, data = immich('GET', f"/api/assets/{asset['id']}/original", raw=True)
    if s != 200: raise RuntimeError(f'original → {s}')
    mime, name = asset.get('originalMimeType') or 'image/jpeg', asset.get('originalFileName') or 'image.jpg'
    if mime not in ('image/jpeg', 'image/png', 'image/gif') or len(data) > 30_000_000:
        from PIL import Image
        b = io.BytesIO(); Image.open(io.BytesIO(data)).convert('RGB').save(b, 'JPEG', quality=93)
        data, mime, name = b.getvalue(), 'image/jpeg', os.path.splitext(name)[0] + '.jpg'
    return name, data, mime

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry', action='store_true'); ap.add_argument('--refresh-gallery', action='store_true'); ap.add_argument('--recheck', action='store_true')
    args = ap.parse_args()
    STATE.mkdir(parents=True, exist_ok=True)
    lock = open(STATE / 'deviantart.lock', 'w')
    try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: return
    if not KEY: sys.exit('No IMMICH_API_KEY (see ~/.config/souldox/immich.env)')
    # Immich treats "Post/deviantart" and "Post/DeviantArt" as two tags; any capitalization counts
    ids = tag_ids(list(TRIGGERS))
    s, every = immich('GET', '/api/tags')
    want = {k.lower() for k in TRIGGERS}
    ids.update({t['value']: t['id'] for t in (every if s == 200 else []) if t['value'].lower() in want})
    todo = {}
    for name in ids:
        for a in tagged(ids[name]): todo.setdefault(a['id'], a)
    results = tag_ids([f'Posted/DeviantArt/{x}' for x in RESULTS])
    if args.recheck:
        # judged before; their result tag comes off (unless dry) and they're judged again below
        for x in ('already-there', 'maybe-there'):
            for a in tagged(results[f'Posted/DeviantArt/{x}']):
                if a['id'] in todo: continue
                todo[a['id']] = a
                if not args.dry: immich('DELETE', f"/api/tags/{results[f'Posted/DeviantArt/{x}']}/assets", {'ids': [a['id']]})
    if not todo and not args.refresh_gallery: return
    da = DeviantArt()
    db = sqlite3.connect(STATE / 'deviantart.sqlite')
    db.execute('create table if not exists gallery (id text primary key, url text, title text, hash text, ar real, thumb blob)')
    if 'thumb' not in {r[1] for r in db.execute('pragma table_info(gallery)')}: db.execute('alter table gallery add column thumb blob')
    refresh_gallery(da, db, full=args.refresh_gallery)
    if not todo: return
    log(f"{len(todo)} to send{' (dry run)' if args.dry else ''}")
    for asset_id in todo:
        s, a = immich('GET', f'/api/assets/{asset_id}')
        if s != 200: log(f'  {asset_id}: asset → {s}'); continue
        tags = [t['value'] for t in a.get('tags') or []]
        anyway = any(t.lower() == 'post/deviantart/anyway' for t in tags)
        rec = record(asset_id)
        out, info = 'failed', {}
        try:
            if a.get('type') != 'IMAGE': raise RuntimeError('only images can go to Sta.sh')
            s, prev = immich('GET', f'/api/assets/{asset_id}/thumbnail?size=preview', raw=True)
            if s != 200: raise RuntimeError(f'preview → {s}')
            near = closest(db, *signature(prev))
            if near and not anyway and near[0] <= CLOSE:
                out = 'already-there' if near[0] <= SAME else 'maybe-there'
                info = {'match': near[1], 'match_title': near[2], 'difference': near[0]}
            else:
                title, da_tags = draft_details(a, rec, tags)
                flags = {'rating': rec.get('rating') or 'unknown', 'ai': 'AI' in tags or any(t.startswith('AI/') for t in tags)}
                if args.dry:
                    log(f"  {a['originalFileName']}: would send as “{title}” {flags} {' '.join(da_tags[:10])}{f' (nearest: {near[0]} apart, {near[2]})' if near else ''}")
                    continue
                s, j = da.stash_submit(title, da_tags, *original(a))
                if s != 200 or not isinstance(j, dict) or j.get('status') != 'success': raise RuntimeError(f'stash/submit → {s} {j}')
                out, info = 'stash', {'itemid': j['itemid'], 'title': title, 'tags': da_tags, **flags}
        except Exception as e:
            info = {'error': str(e)[:500]}
        if args.dry: log(f"  {a['originalFileName']}: {out} {json.dumps(info)[:200]}"); continue
        rec = dict(record(asset_id))
        rec['deviantart'] = {**info, 'result': out, 'at': time.strftime('%Y-%m-%dT%H:%M:%S')}
        immich('PUT', '/api/assets/metadata', {'items': [{'assetId': asset_id, 'key': 'souldox', 'value': rec}]})
        immich('PUT', '/api/tags/assets', {'tagIds': [results[f'Posted/DeviantArt/{out}']], 'assetIds': [asset_id]})
        if out != 'failed':
            for name, tid in ids.items():
                if name in tags: immich('DELETE', f'/api/tags/{tid}/assets', {'ids': [asset_id]})
        log(f"  {a['originalFileName']}: {out} {json.dumps(info)[:300]}")

if __name__ == '__main__':
    main()
