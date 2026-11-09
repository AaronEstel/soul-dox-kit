#!/usr/bin/env python3
"""
Enriches the Immich library for the archive, on the machine with the GPU (it reads Immich over HTTP and runs the
models locally). Two passes, both incremental: a local state file remembers what each asset has had, so a nightly run
only touches what's new.

  --tags      WD14 tags (SmilingWolf/wd-eva02-large-tagger-v3) as Immich tags: general tags with spaces for
              underscores, the most likely rating as "rating:<x>", recognized characters under "Character/";
              for AI images, the prompt (A1111 "parameters" or ComfyUI "prompt" in the PNG, or an uploaded prompt in
              the description of images tagged generated-image / Gemini/generated / dalle) saved, and used as the
              description when that's empty; for external-library files, an album per folder and its parents.
  --captions  a caption and descriptive tags from a vision model through Ollama (qwen3-vl:30b-a3b-instruct), given
              the date taken, albums, sender, recognized people, the text Immich read and the WD14 tags as context;
              the caption becomes the description when that's empty. Images with a prompt are skipped, and so are
              other AI images unless they're named with --ids or --ids-file. Each new caption also gets the tag
              "Soul Dox/unredacted", which immich-redact-captions.js --pending clears once it has checked it.

Everything also goes into the asset's metadata under the key "souldox" (rating, booru, characters, prompt, caption,
tags, model, versions), which the archive's tools read back.

  python3 immich_enrich.py --tags [--captions] [--limit N] [--ids a,b | --ids-file ids.txt] [--dry] [--redo]

Config: ~/.config/souldox/immich.env with IMMICH_API_KEY (and IMMICH_URL, default http://localhost:2283). The key
needs asset read/update/download/view, asset metadata read/update, tag read/create/asset, album read/create/asset
add, person read. Optional ~/.config/souldox/people.json, { "Name": "they/them" }, tells captions the pronouns or
sex of people Immich recognizes. Video, captions of videos and pets are for later versions.
"""
import argparse, base64, csv, fcntl, io, json, os, re, sqlite3, sys, threading, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

TAGS_V, CAPTION_V = 2, 2   # tags v2: AI, AI/<model>, AI/LoRA/<name>; captions v2: memes described, jokes not explained
STATE = Path(os.environ.get('SOULDOX_STATE', Path.home() / '.local/share/souldox'))
WD14_REPO = os.environ.get('WD14_REPO', 'SmilingWolf/wd-eva02-large-tagger-v3')
GENERAL_T, CHARACTER_T, MAX_GENERAL = 0.35, 0.85, 40
OLLAMA = os.environ.get('OLLAMA_URL', 'http://localhost:11434')
VLM = os.environ.get('CAPTION_MODEL', 'qwen3-vl:30b-a3b-instruct')
AI_TAGS = {'generated-image', 'generated-video', 'Gemini/generated', 'dalle'}
# Upload tags that name the service an AI image came from, and DeviantArt tags that mark AI art
SERVICE_TAGS = {'dalle': 'DALL-E', 'Gemini/generated': 'Gemini', 'grok-imagine': 'Grok Imagine', 'grok-aurora': 'Grok Aurora', 'google-flow': 'Google Flow'}
AI_ART_TAGS = {'deviantart/ai', 'deviantart/aiart', 'deviantart/aigenerated', 'deviantart/aigeneratedart', 'deviantart/aiartwork', 'deviantart/aiartcommunity'}
AI_FOLDERS = ('/mnt/outputs/',)   # external-library folders that hold only generated images
# New captions get this tag until immich-redact-captions.js --pending has cleaned them (asset dates don't show it)
UNREDACTED = 'Soul Dox/unredacted'

def log(msg):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    with open(STATE / 'enrich.log', 'a', encoding='utf-8') as f: f.write(line + '\n')

# ---- Immich ------------------------------------------------------------------------------------------------------

env = {}
cfg = Path.home() / '.config/souldox/immich.env'
if cfg.exists():
    for l in cfg.read_text().splitlines():
        if '=' in l and not l.lstrip().startswith('#'): k, v = l.split('=', 1); env[k.strip()] = v.strip()
# What a caption should know about a named person, such as pronouns or sex: { "Name": "they/them" }
people_file = Path.home() / '.config/souldox/people.json'
PEOPLE = json.loads(people_file.read_text(encoding='utf-8')) if people_file.exists() else {}
URL = (os.environ.get('IMMICH_URL') or env.get('IMMICH_URL') or 'http://localhost:2283').rstrip('/')
KEY = os.environ.get('IMMICH_API_KEY') or env.get('IMMICH_API_KEY')

def api(method, path, body=None, raw=False, headers=None, tries=4):
    for i in range(tries):
        req = urllib.request.Request(URL + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'x-api-key': KEY, 'Content-Type': 'application/json', 'Accept': 'application/json', **(headers or {})})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                d = r.read()
                return r.status, (d if raw else (json.loads(d) if d else None))
        except urllib.error.HTTPError as e:
            if e.code < 500 or i == tries - 1: return e.code, e.read()[:300]
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if i == tries - 1: raise
        time.sleep(2 * (i + 1))

def all_assets():
    page = 1
    while page:
        s, j = api('POST', '/api/search/metadata', {'page': page, 'size': 1000})
        if s != 200: raise RuntimeError(f'search → {s} {j}')
        yield from j['assets']['items']
        page = int(j['assets']['nextPage']) if j['assets'].get('nextPage') else 0

# ---- tags in Immich: name -> id, created on first use; assignments batched per tag ---------------------------------

class Tags:
    """Immich writes tags into each asset's XMP sidecar and re-reads its metadata: one job per call per asset. So all
    of an asset's tags go in one call (PUT /api/tags/assets), never one call per tag across many assets."""
    def __init__(self, dry):
        self.dry, self.ids, self.pending, self.lock = dry, {}, {}, threading.Lock()
        s, j = api('GET', '/api/tags')
        for t in j or []: self.ids[t['value']] = t['id']
    def add(self, names, asset_id):
        with self.lock: self.pending.setdefault(asset_id, set()).update(names)
    def flush(self):
        with self.lock: pending, self.pending = self.pending, {}
        if self.dry or not pending: return
        new = sorted({n for names in pending.values() for n in names if n not in self.ids})
        for i in range(0, len(new), 500):
            s, j = api('PUT', '/api/tags', {'tags': new[i:i + 500]})
            if s == 200:
                for t in j: self.ids[t['value']] = t['id']
        def one(item):
            asset_id, names = item
            tag_ids = [self.ids[n] for n in names if n in self.ids]
            if tag_ids: api('PUT', '/api/tags/assets', {'tagIds': tag_ids, 'assetIds': [asset_id]})
        with ThreadPoolExecutor(8) as p: list(p.map(one, pending.items()))

class Albums:
    """Album per external-library folder (path relative to the mount, e.g. "outputs/comfy/sb_mt") and its parents."""
    def __init__(self, dry):
        self.dry, self.ids, self.pending, self.lock = dry, {}, {}, threading.Lock()
        s, j = api('GET', '/api/albums')
        for a in j or []: self.ids.setdefault(a['albumName'], a['id'])
    def add(self, path, asset_id):
        parts = path.split('/')[2:-1]   # /mnt/<a>/<b>/file -> [a, b]
        with self.lock:
            for i in range(1, len(parts) + 1): self.pending.setdefault('/'.join(parts[:i]), set()).add(asset_id)
    def flush(self):
        with self.lock: pending, self.pending = self.pending, {}
        if self.dry: return
        for name, ids in pending.items():
            if name not in self.ids:
                s, j = api('POST', '/api/albums', {'albumName': name})
                if s not in (200, 201): continue
                self.ids[name] = j['id']
            api('PUT', f"/api/albums/{self.ids[name]}/assets", {'ids': list(ids)})

def album_membership():
    """asset id -> album names, for caption context (one pass over every album)."""
    s, albums = api('GET', '/api/albums')
    out = {}
    for a in albums or []:
        page = 1
        while page:
            s, j = api('POST', '/api/search/metadata', {'albumIds': [a['id']], 'page': page, 'size': 1000})
            if s != 200: break
            for x in j['assets']['items']: out.setdefault(x['id'], []).append(a['albumName'])
            page = int(j['assets']['nextPage']) if j['assets'].get('nextPage') else 0
    return out

# ---- prompts embedded in PNGs -------------------------------------------------------------------------------------

def png_text(buf):
    if buf[:8] != b'\x89PNG\r\n\x1a\n': return {}
    out, i = {}, 8
    while i + 8 <= len(buf):
        n = int.from_bytes(buf[i:i + 4], 'big'); kind = buf[i + 4:i + 8]
        if i + 12 + n > len(buf) or kind == b'IDAT': break
        d = buf[i + 8:i + 8 + n]
        if kind in (b'tEXt', b'iTXt'):
            k, _, v = d.partition(b'\0')
            if kind == b'iTXt': v = v[2:].split(b'\0', 2)[-1]
            out[k.decode('latin1')] = v.decode('utf-8', 'replace')
        i += 12 + n
    return out

def prompt_from_png(chunks):
    if 'parameters' in chunks:   # Automatic1111
        return chunks['parameters'].split('\nNegative prompt:')[0].strip() or None
    if 'prompt' in chunks:       # ComfyUI: follow a sampler's positive input to its text
        try: g = json.loads(chunks['prompt'])
        except ValueError: return None
        def text_of(node_id, depth=0):
            n = g.get(str(node_id)) or {}
            ins = n.get('inputs', {})
            for k in ('text', 'text_g', 'prompt', 'positive', 'string'):
                v = ins.get(k)
                if isinstance(v, str) and v.strip(): return v.strip()
                if isinstance(v, list) and depth < 6:
                    t = text_of(v[0], depth + 1)
                    if t: return t
            for v in ins.values():
                if isinstance(v, list) and depth < 6 and v and isinstance(v[0], str):
                    t = text_of(v[0], depth + 1)
                    if t: return t
            return None
        for n in g.values():
            pos = (n.get('inputs') or {}).get('positive')
            if isinstance(pos, list):
                t = text_of(pos[0])
                if t: return t
        texts = [n['inputs']['text'] for n in g.values() if 'TextEncode' in n.get('class_type', '') and isinstance((n.get('inputs') or {}).get('text'), str)]
        return max(texts, key=len) if texts else None
    return None

def base_name(f):
    """'SDXL/juggernautXL_v9.safetensors' -> 'juggernautXL_v9' (no slashes: Immich reads them as tag levels)"""
    return re.sub(r'\.(safetensors|ckpt|pt|pth|gguf|bin)$', '', str(f).replace('\\', '/').split('/')[-1], flags=re.I).strip()

def models_from_png(chunks):
    """(checkpoints, LoRAs) named in an A1111 or ComfyUI PNG."""
    models, loras = set(), set()
    p = chunks.get('parameters')
    if p:
        m = re.search(r'(?:^|, |\n)Model: ([^,\n]+)', p)
        if m: models.add(base_name(m.group(1)))
        loras.update(base_name(x) for x in re.findall(r'<lora:([^:>]+)', p))
        m = re.search(r'Lora hashes: "([^"]+)"', p)
        if m: loras.update(base_name(x.split(':')[0]) for x in m.group(1).split(','))
    if 'prompt' in chunks:
        try: g = json.loads(chunks['prompt'])
        except ValueError: g = {}
        for n in g.values() if isinstance(g, dict) else []:
            kind, ins = n.get('class_type', ''), n.get('inputs') or {}
            for k in ('ckpt_name', 'unet_name'):
                if isinstance(ins.get(k), str) and ('Checkpoint' in kind or 'UNET' in kind or 'Unet' in kind): models.add(base_name(ins[k]))
            if 'Lora' in kind and isinstance(ins.get('lora_name'), str): loras.add(base_name(ins['lora_name']))
    return sorted(m for m in models if m), sorted(l for l in loras if l)

def ai_info(path, cur_tags, chunks):
    """Whether an image is AI-generated, and which models, LoRAs or service made it."""
    models, loras = models_from_png(chunks) if chunks else ([], [])
    services = sorted({v for k, v in SERVICE_TAGS.items() if k in cur_tags and (k != 'google-flow' or 'generated-image' in cur_tags)})
    is_ai = bool(path.startswith(AI_FOLDERS) or cur_tags & AI_TAGS or cur_tags & AI_ART_TAGS or models or loras or services
                 or (chunks and ('parameters' in chunks or 'prompt' in chunks)))
    return is_ai, models + services, loras

# ---- models -------------------------------------------------------------------------------------------------------

class WD14:
    def __init__(self):
        import torch  # noqa: F401  (loads the CUDA libraries onnxruntime needs)
        import numpy as np, onnxruntime as ort
        from huggingface_hub import hf_hub_download
        ort.preload_dlls()
        self.np = np
        self.sess = ort.InferenceSession(hf_hub_download(WD14_REPO, 'model.onnx'), providers=['CUDAExecutionProvider', 'CPUExecutionProvider'])
        rows = list(csv.DictReader(open(hf_hub_download(WD14_REPO, 'selected_tags.csv'), encoding='utf-8')))
        self.names = [r['name'] for r in rows]; self.cats = np.array([int(r['category']) for r in rows])
        self.size = self.sess.get_inputs()[0].shape[1]
        log(f"WD14 {WD14_REPO} on {self.sess.get_providers()[0]}")
    def __call__(self, img):
        from PIL import Image
        np = self.np
        w, h = img.size; m = max(w, h)
        c = Image.new('RGB', (m, m), (255, 255, 255)); c.paste(img, ((m - w) // 2, (m - h) // 2))
        arr = np.ascontiguousarray(np.asarray(c.resize((self.size, self.size), Image.BICUBIC), dtype=np.float32)[:, :, ::-1][None])
        p = self.sess.run(None, {self.sess.get_inputs()[0].name: arr})[0][0]
        rating = self.names[int(np.argmax(np.where(self.cats == 9, p, -1)))]
        gen = sorted(((float(p[i]), self.names[i]) for i in np.where((self.cats == 0) & (p >= GENERAL_T))[0]), reverse=True)[:MAX_GENERAL]
        chars = [self.names[i] for i in np.where((self.cats == 4) & (p >= CHARACTER_T))[0]]
        return {'rating': rating, 'general': [n for _, n in gen], 'characters': chars}

def tag_name(t): return t.replace('_', ' ').strip()
def char_name(t): return re.sub(r'\s+', ' ', t.replace('_', ' ')).strip().title()

PROMPT = """You are describing one image from a person's private life archive, so that it can be searched and understood later alongside the day and conversation it came from.

Background known about the image (for your understanding; don't repeat dates or file names):
{ctx}
Tags an image tagger found (may be wrong): {tags}

Return JSON with two fields:
- "caption": 2 to 4 plain sentences. Start with what matters most (who or what, doing what, where), then details that would help someone remember or find it. Describe people by appearance; use a name only when the background says who is in the image, and when it gives someone's pronouns or sex, use those rather than guessing from looks. Quote visible text exactly, and for chats or screenshots say who said what. Describe nudity and sexual content plainly and factually when present. For a meme or comic, describe the pictures and give the text panel by panel; name the template or show only when you are sure; don't explain the joke or say what it means, implies, puns on or parodies. The background says who sent or shared the image, not who made it or who is in it: don't describe the image as a message, a chat or a screenshot unless it shows one, and don't mention the sender, the app, or the date. For creatures that are part human and part animal, name the form (centaur, drider/arachne, harpy, mermaid and so on). Don't mistake reflections, shadows or lighting for objects or patterns. Don't list what is absent.
- "tags": 8 to 15 short descriptive phrases of 1 to 4 plain words each, the way a person would search for this image later (for example "mother holding baby", "steampunk spider rider", "highway at sunset", "group chat screenshot"), most important first. Use spaces, not underscores. Don't copy the image tagger's tags; add what they miss: the situation, the relationship, the purpose, the mood. No names, apps or dates from the background unless they are visible in the image."""

def caption(img_bytes, ctx, hint, retry=False):
    # num_predict stops a model stuck repeating itself; the retry runs warmer and penalizes repeats
    opts = {'temperature': 0.7, 'repeat_penalty': 1.25} if retry else {'temperature': 0.2}
    body = json.dumps({'model': VLM, 'prompt': PROMPT.format(ctx=ctx, tags=hint), 'images': [base64.b64encode(img_bytes).decode()], 'stream': False, 'keep_alive': '30m',
                       'format': {'type': 'object', 'properties': {'caption': {'type': 'string'}, 'tags': {'type': 'array', 'items': {'type': 'string'}}}, 'required': ['caption', 'tags']},
                       'options': {**opts, 'num_ctx': 8192, 'num_predict': 1024}}).encode()
    req = urllib.request.Request(OLLAMA + '/api/generate', data=body, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=600) as r: out = json.loads(r.read())['response']
    try: res = json.loads(out)
    except json.JSONDecodeError:
        if retry: raise
        return caption(img_bytes, ctx, hint, retry=True)
    return res.get('caption', '').strip(), [t.strip() for t in res.get('tags', []) if isinstance(t, str) and t.strip()][:15]

# ---- per asset ----------------------------------------------------------------------------------------------------

def fetch(a, want_caption, albums_of, has_record):
    """Everything an asset needs from Immich, in a worker thread."""
    out = {'a': a, 'chunks': {}}
    s, out['detail'] = api('GET', f"/api/assets/{a['id']}")
    if s != 200: return None
    s, prev = api('GET', f"/api/assets/{a['id']}/thumbnail?size=preview", raw=True)
    if s != 200 or not prev or prev[:2] != b'\xff\xd8': return None
    out['preview'] = prev
    path = a.get('originalPath', '')
    if path.lower().endswith('.png') and path.startswith('/mnt/'):
        # the text chunks (prompt, workflow) come before the image data
        s, head = api('GET', f"/api/assets/{a['id']}/original", raw=True, headers={'Range': 'bytes=0-524287'})
        if s in (200, 206): out['chunks'] = png_text(head)
        out['prompt'] = prompt_from_png(out['chunks'])
    # the existing record matters only for what an earlier caption pass wrote
    out['record'] = {}
    if has_record:
        s, meta = api('GET', f"/api/assets/{a['id']}/metadata")
        if s == 200: out['record'] = next((m['value'] for m in (meta or []) if isinstance(m, dict) and m.get('key') == 'souldox'), {})
    if want_caption:
        s, ocr = api('GET', f"/api/assets/{a['id']}/ocr")
        out['ocr'] = ' '.join(o.get('text', '') for o in (ocr or []) if isinstance(o, dict)).strip() if s == 200 else ''
        out['albums'] = albums_of.get(a['id'], [])
    return out

def context(f):
    a, d = f['a'], f['detail']
    tags = [t['value'] for t in d.get('tags') or []]
    bits = [f"Taken: {(d.get('localDateTime') or a.get('localDateTime') or '')[:10]}"]
    if a.get('originalPath', '').startswith('/mnt/'): bits.append(f"Library folder: {'/'.join(a['originalPath'].split('/')[2:-1])}")
    if f.get('albums'): bits.append(f"Albums: {', '.join(f['albums'][:4])}")
    sender = [t[5:] for t in tags if t.startswith('From/')]
    if sender: bits.append(f"Shared in a chat by: {sender[0]}")
    people = [p['name'] for p in d.get('people') or [] if p.get('name')]
    if people: bits.append(f"People recognized in it: {', '.join(n + (f' ({PEOPLE[n]})' if PEOPLE.get(n) else '') for n in people[:8])}")
    desc = ((d.get('exifInfo') or {}).get('description') or '').strip()
    if desc: bits.append(f"Existing description: {desc[:400]}")
    if f.get('ocr'): bits.append(f"Text detected in the image: {f['ocr'][:500]}")
    bits.append(f"File name: {a.get('originalFileName', '')[:100]}")
    return '\n'.join(bits)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--tags', action='store_true'); ap.add_argument('--captions', action='store_true')
    ap.add_argument('--limit', type=int, default=0); ap.add_argument('--ids', default='')
    ap.add_argument('--ids-file', help='asset ids, one per line, done in this order (too many for --ids)')
    ap.add_argument('--dry', action='store_true'); ap.add_argument('--redo', action='store_true')
    args = ap.parse_args()
    if not (args.tags or args.captions): ap.error('pick --tags and/or --captions')
    if not KEY: sys.exit('No IMMICH_API_KEY (see ~/.config/souldox/immich.env)')
    STATE.mkdir(parents=True, exist_ok=True)
    lock = open(STATE / 'enrich.lock', 'w')
    try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: sys.exit('another enrich run is going')
    db = sqlite3.connect(STATE / 'enrich.sqlite')
    db.execute('create table if not exists done (id text primary key, tags_v int default 0, caption_v int default 0, kind text, updated text)')
    seen = {r[0]: (r[1], r[2], r[3]) for r in db.execute('select id, tags_v, caption_v, kind from done')}

    order = [l.strip() for l in open(args.ids_file)] if args.ids_file else []
    order = {i: n for n, i in enumerate(i for i in order if i)}
    want = (set(args.ids.split(',')) - {''}) | set(order)
    todo = []
    for a in all_assets():
        if a.get('isTrashed') or a.get('type') != 'IMAGE' or (want and a['id'] not in want): continue
        tv, cv, kind = seen.get(a['id'], (0, 0, None))
        need_tags = args.tags and (args.redo or tv < TAGS_V)
        need_cap = args.captions and kind != 'prompt' and (kind != 'ai' or want) and (args.redo or cv < CAPTION_V)
        if need_tags or need_cap: todo.append((a, need_tags, need_cap))
    if order: todo.sort(key=lambda t: order.get(t[0]['id'], len(order)))
    if args.limit: todo = todo[:args.limit]
    log(f"{len(todo)} images to do ({sum(t[1] for t in todo)} tags, {sum(t[2] for t in todo)} captions){' — dry run' if args.dry else ''}")
    if not todo: return

    from PIL import Image
    wd14 = WD14()
    tags, albums = Tags(args.dry), Albums(args.dry)
    albums_of = album_membership() if any(t[2] for t in todo) else {}
    done = errors = 0; t0 = time.time()
    AHEAD = 96   # assets fetched ahead of the GPU; bounded so previews don't pile up in memory
    with ThreadPoolExecutor(24) as pool:
        queue = []
        for i in range(len(todo)):
            while len(queue) < AHEAD and i + len(queue) < len(todo):
                a_, nt_, nc_ = todo[i + len(queue)]
                # the record is always read: even a new asset may already carry hand edits ("removed")
                queue.append((pool.submit(fetch, a_, nc_, albums_of, True), a_, nt_, nc_))
            fut, a, need_tags, need_cap = queue.pop(0)
            try:
                f = fut.result()
                if not f: errors += 1; continue
                d = f['detail']
                img = Image.open(io.BytesIO(f['preview'])).convert('RGB')
                w = wd14(img)
                cur_tags = {t['value'] for t in d.get('tags') or []}
                desc = ((d.get('exifInfo') or {}).get('description') or '').strip()
                prompt = f.get('prompt') or (desc if desc and cur_tags & AI_TAGS else None)
                rec = dict(f['record'] or {})
                # a description that is only an earlier caption of ours gets the new caption
                if need_cap and desc and desc == (rec.get('caption') or '').strip(): desc = ''
                # tags taken off by hand (the viewer's tag pages record them in "removed") stay off
                removed = set(rec.get('removed') or [])
                w['general'] = [t for t in w['general'] if tag_name(t) not in removed]
                w['characters'] = [c for c in w['characters'] if f"Character/{char_name(c)}" not in removed]
                rec.update({'rating': w['rating'], 'booru': w['general'], 'characters': w['characters'], 'tags_v': TAGS_V, 'tagger': WD14_REPO})
                if prompt: rec['prompt'] = prompt
                new_desc = None
                names = [tag_name(t) for t in w['general'] if '/' not in t] + [f"rating:{w['rating']}"] + [f"Character/{char_name(c)}" for c in w['characters'] if '/' not in c]
                is_ai, models, loras = ai_info(a.get('originalPath', ''), cur_tags, f.get('chunks'))
                if is_ai or prompt:
                    names += ['AI'] + [f'AI/{m}' for m in models] + [f'AI/LoRA/{l}' for l in loras]
                    rec['ai'] = {'models': models, 'loras': loras}
                names = [n for n in names if n not in removed]
                if need_tags:
                    tags.add(names, a['id'])
                    if a.get('originalPath', '').startswith('/mnt/'): albums.add(a['originalPath'], a['id'])
                    if prompt and not desc: new_desc = prompt[:2000]
                # AI images are captioned only when asked for by id; otherwise they're marked and left
                if is_ai and not want: need_cap = False
                if need_cap and not prompt:
                    b = io.BytesIO(); im = img.copy(); im.thumbnail((1280, 1280)); im.save(b, 'JPEG', quality=90)
                    hint = ', '.join(([f"rating:{w['rating']}"] + w['characters'] + w['general'])[:40])
                    cap, ctags = caption(b.getvalue(), context(f), hint)
                    rec.update({'caption': cap, 'tags': ctags, 'caption_v': CAPTION_V, 'model': VLM, 'captioned': time.strftime('%Y-%m-%d')})
                    tags.add([UNREDACTED], a['id'])
                    if cap and not desc and not new_desc: new_desc = cap
                if args.dry:
                    if done < 12: log(f"  {a['originalFileName']}: {w['rating']}, {', '.join(w['general'][:6])}{' | ' + ', '.join(n for n in names if n.startswith('AI')) if is_ai or prompt else ''}{' | prompt: ' + prompt[:60] if prompt else ''}{' | ' + rec.get('caption', '')[:160] if need_cap and not prompt else ''}")
                else:
                    api('PUT', '/api/assets/metadata', {'items': [{'assetId': a['id'], 'key': 'souldox', 'value': rec}]})
                    if new_desc: api('PUT', f"/api/assets/{a['id']}", {'description': new_desc})
                    tv0, cv0, _ = seen.get(a['id'], (0, 0, None))
                    db.execute('insert or replace into done values (?,?,?,?,?)', (a['id'], TAGS_V if need_tags else tv0, CAPTION_V if (need_cap and not prompt) else cv0,
                                                                                'prompt' if prompt else 'ai' if is_ai else 'image', time.strftime('%Y-%m-%dT%H:%M:%S')))
                done += 1
                if done % 200 == 0:
                    tags.flush(); albums.flush(); db.commit()
                    rate = done / (time.time() - t0)
                    log(f"  {done}/{len(todo)} ({rate:.1f}/s, ~{(len(todo) - done) / rate / 3600:.1f} h left), {errors} skipped")
            except Exception as e:  # one bad asset never stops the run
                errors += 1
                log(f"  error on {a['id']} ({a.get('originalFileName', '')}): {e}")
    tags.flush(); albums.flush(); db.commit()
    log(f"done: {done} images, {errors} skipped, {(time.time() - t0) / 60:.0f} min")

if __name__ == '__main__':
    main()
