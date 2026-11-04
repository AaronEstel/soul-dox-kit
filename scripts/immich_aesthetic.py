#!/usr/bin/env python3
"""
Generic aesthetic scores for the Immich library, on the machine with the GPU: aesthetic-predictor v2.5
(discus0434), a small head on SigLIP so400m-patch14-384 (the first SigLIP, not Immich's SigLIP 2), scoring each
asset's preview on roughly 1 to 10 (about 5.5 and up reads as good). Incremental: a run scores only what the state
file doesn't have yet.

  python3 immich_aesthetic.py [--ids-file ids.txt] [--limit N] [--redo]
  python3 immich_aesthetic.py --stats            how the stored scores spread

Scores go to ~/.local/share/souldox/aesthetic.sqlite (id, score, model, updated). The head's weights are fetched
once from the project's GitHub into the torch hub cache. Config as for immich_enrich.py (~/.config/souldox/immich.env).
"""
import argparse, io, sqlite3, sys, time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from immich_enrich import STATE, api, all_assets, log   # noqa: E402

ENCODER = 'google/siglip-so400m-patch14-384'
HEAD_URL = 'https://github.com/discus0434/aesthetic-predictor-v2-5/raw/main/models/aesthetic_predictor_v2_5.pth'
MODEL = 'aesthetic-predictor-v2.5'
BATCH = 32

def load():
    import torch, torch.nn as nn
    from transformers import SiglipImageProcessor, SiglipVisionModel
    dev = 'cuda' if torch.cuda.is_available() else 'cpu'
    dtype = torch.float16 if dev == 'cuda' else torch.float32
    enc = SiglipVisionModel.from_pretrained(ENCODER, torch_dtype=dtype).to(dev).eval()
    proc = SiglipImageProcessor.from_pretrained(ENCODER)
    # the same layers as the package's AestheticPredictorV2_5Head, so its state dict loads as is
    head = nn.Module(); head.scoring_head = nn.Sequential(
        nn.Linear(enc.config.hidden_size, 1024), nn.Dropout(0.5), nn.Linear(1024, 128), nn.Dropout(0.5),
        nn.Linear(128, 64), nn.Dropout(0.5), nn.Linear(64, 16), nn.Dropout(0.2), nn.Linear(16, 1))
    # weights_only: the .pth is unpickled as plain tensors, never as arbitrary objects
    head.load_state_dict(torch.hub.load_state_dict_from_url(HEAD_URL, map_location='cpu', weights_only=True))
    head = head.to(dev, dtype).eval()
    def score(images):
        with torch.no_grad():
            x = proc(images=images, return_tensors='pt')['pixel_values'].to(dev, dtype)
            e = enc(pixel_values=x).pooler_output
            e = e / e.norm(dim=-1, keepdim=True)
            return head.scoring_head(e).float().squeeze(-1).cpu().tolist()
    log(f"{MODEL} on {dev}")
    return score

def preview(aid):
    s, d = api('GET', f'/api/assets/{aid}/thumbnail?size=preview', raw=True)
    if s != 200 or not d: return aid, None
    from PIL import Image
    try: return aid, Image.open(io.BytesIO(d)).convert('RGB')
    except Exception: return aid, None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ids-file'); ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--redo', action='store_true'); ap.add_argument('--stats', action='store_true')
    a = ap.parse_args()
    STATE.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(STATE / 'aesthetic.sqlite')
    db.execute('create table if not exists score (id text primary key, score real, model text, updated text)')
    if a.stats:
        rows = sorted(r[0] for r in db.execute('select score from score'))
        if rows: print(len(rows), 'scored; percentiles', {p: round(rows[min(len(rows) - 1, len(rows) * p // 100)], 2) for p in (5, 20, 40, 50, 60, 80, 95, 99)})
        return

    have = set() if a.redo else {r[0] for r in db.execute('select id from score')}
    if a.ids_file: want = [l.strip() for l in open(a.ids_file) if l.strip()]
    else: want = [x['id'] for x in all_assets() if x.get('type') == 'IMAGE' and not x.get('isTrashed')]
    todo = [i for i in dict.fromkeys(want) if i not in have]
    if a.limit: todo = todo[:a.limit]
    log(f"aesthetic: {len(todo)} images to score ({len(want) - len(todo)} already)")
    if not todo: return

    score = load()
    done = failed = 0; t0 = time.time()
    AHEAD = BATCH * 4   # previews fetched ahead of the GPU, bounded so they don't pile up in memory
    with ThreadPoolExecutor(16) as pool:
        futs = deque(pool.submit(preview, i) for i in todo[:AHEAD]); nxt = len(futs)
        for k, b in enumerate(range(0, len(todo), BATCH)):
            got = []
            for _ in range(min(BATCH, len(todo) - b)):
                got.append(futs.popleft().result())
                if nxt < len(todo): futs.append(pool.submit(preview, todo[nxt])); nxt += 1
            ok = [(i, im) for i, im in got if im is not None]
            failed += len(got) - len(ok)
            if ok:
                now = time.strftime('%Y-%m-%dT%H:%M:%S')
                db.executemany('insert or replace into score values (?,?,?,?)', [(i, round(s, 3), MODEL, now) for (i, _), s in zip(ok, score([im for _, im in ok]))])
                done += len(ok)
            if (k + 1) % 50 == 0 or b + BATCH >= len(todo):
                db.commit(); rate = done / (time.time() - t0)
                log(f"  {done}/{len(todo)} ({rate:.1f}/s, ~{(len(todo) - done) / max(rate, 1e-9) / 3600:.1f} h left), {failed} failed")
    db.commit()
    log(f"aesthetic done: {done} scored, {failed} failed, {(time.time() - t0) / 60:.0f} min")

if __name__ == '__main__':
    main()
