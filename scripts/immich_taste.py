#!/usr/bin/env python3
"""
A personal taste score for the Immich library: a linear classifier on the SigLIP 2 vectors Immich keeps for smart
search, trained on what the owner kept (albums of art they collected, posted or put on a slideshow; images they
sent someone) against everything else. Runs on the machine with the database; no image pass.

  python3 immich_taste.py            train, report how well held-out picks rank, score every image
  python3 immich_taste.py --stats    how the stored scores spread

Config ~/.config/souldox/taste.json: {"albums": ["album name", ...], "ids_files": ["picks.txt", ...]}, where an ids
file has an asset id first on each line (tab-separated extras are ignored). Vectors come from Postgres
(IMMICH_DB_URL in immich.env, a read-only role on smart_search and asset). Scores go to
~/.local/share/souldox/taste.sqlite (id, score 0-1, pct = percentile across the library, updated).

The report's key number is the AI-outputs AUC: within the generated-image folders, how well held-out picks rank
above the generations that weren't picked, since there "art versus photo" can't carry the score.
"""
import argparse, json, os, sqlite3, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from immich_enrich import STATE, AI_FOLDERS, api, env, log   # noqa: E402

CFG = Path.home() / '.config/souldox/taste.json'

def vectors():
    import numpy as np, psycopg
    with psycopg.connect(env['IMMICH_DB_URL']) as c:
        rows = c.execute('select s."assetId"::text, s.embedding::text, a."originalPath" from smart_search s join asset a on a.id = s."assetId" '
                         'where a.type = %s and a."deletedAt" is null', ('IMAGE',)).fetchall()
    ids = [r[0] for r in rows]
    X = np.array([np.fromstring(r[1].strip('[]'), sep=',', dtype=np.float32) for r in rows])
    return ids, X, [r[2] or '' for r in rows]

def album_ids(names):
    s, albums = api('GET', '/api/albums')
    by = {}
    for a in albums: by.setdefault(a['albumName'], []).append(a['id'])
    out = {}
    for n in names:
        if n not in by: log(f"taste: no album named {n!r}"); continue
        for aid in by[n]:
            page = 1
            while page:
                s, j = api('POST', '/api/search/metadata', {'page': page, 'size': 1000, 'albumIds': [aid]})
                for x in j['assets']['items']: out.setdefault(x['id'], n)
                page = int(j['assets']['nextPage']) if j['assets'].get('nextPage') else 0
    return out

def fit(X, y, w, epochs=300):
    """Weighted L2 logistic regression, full batch on the GPU if there is one."""
    import torch
    dev = 'cuda' if torch.cuda.is_available() else 'cpu'
    Xt, yt, wt = (torch.tensor(a, device=dev) for a in (X, y.astype('float32'), w.astype('float32')))
    lin = torch.nn.Linear(X.shape[1], 1).to(dev)
    opt = torch.optim.LBFGS(lin.parameters(), lr=1, max_iter=epochs, history_size=20, line_search_fn='strong_wolfe')
    def closure():
        opt.zero_grad()
        loss = (torch.nn.functional.binary_cross_entropy_with_logits(lin(Xt).squeeze(-1), yt, reduction='none') * wt).sum() / wt.sum() \
               + 1e-4 * (lin.weight ** 2).sum()
        loss.backward(); return loss
    opt.step(closure)
    return lambda Z: torch.sigmoid(lin(torch.tensor(Z, device=dev)).squeeze(-1)).detach().cpu().numpy(), lin

def near_copies(X, y, cand, thr):
    """Candidates whose vector is at least thr cosine-similar to some pick (vectors are unit length)."""
    import numpy as np, torch
    dev = 'cuda' if torch.cuda.is_available() else 'cpu'
    P = torch.tensor(X[y], device=dev, dtype=torch.float16)
    out = np.zeros(len(X), bool); idx = np.where(cand)[0]
    for b in range(0, len(idx), 8192):
        C = torch.tensor(X[idx[b:b + 8192]], device=dev, dtype=torch.float16)
        out[idx[b:b + 8192]] = ((C @ P.T).max(dim=1).values >= thr).cpu().numpy()
    return out

def auc(pos, neg):
    import numpy as np
    if not len(pos) or not len(neg): return float('nan')
    s = np.concatenate([pos, neg]); r = s.argsort().argsort() + 1
    return float((r[:len(pos)].sum() - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg)))

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--stats', action='store_true')
    ap.add_argument('--near', type=float, default=0.95, help='cosine at which an AI output counts as a copy of a pick')
    ap.add_argument('--hard', type=float, default=1.0, help='extra weight on AI outputs that were not picked')
    ap.add_argument('--dry', action='store_true', help='report only; keep the stored scores')
    a = ap.parse_args()
    import numpy as np
    STATE.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(STATE / 'taste.sqlite')
    if db.execute("select count(*) from pragma_table_info('score') where name = 'pick'").fetchone()[0] == 0:
        db.execute('drop table if exists score')
    # pick: '' for the rest, else where the image was picked (album, ids file, or "near copy of a pick")
    db.execute('create table if not exists score (id text primary key, score real, pct real, pick text, ai int, updated text)')
    if a.stats:
        rows = sorted(r[0] for r in db.execute('select score from score'))
        if rows: print(len(rows), 'scored; percentiles', {p: round(rows[min(len(rows) - 1, len(rows) * p // 100)], 3) for p in (5, 20, 50, 80, 95, 99)})
        return

    cfg = json.loads(CFG.read_text())
    src = album_ids(cfg.get('albums', []))
    for f in cfg.get('ids_files', []):
        for l in open(Path(f).expanduser()):
            if l.strip(): src.setdefault(l.split('\t')[0].strip(), Path(f).stem)
    ids, X, paths = vectors()
    y = np.array([i in src for i in ids])
    ai = np.array([p.startswith(AI_FOLDERS) for p in paths])
    group = np.array([src.get(i, '') for i in ids])
    log(f"taste: {len(ids)} images with vectors, {y.sum()} picks ({len(src) - y.sum()} picks lack a vector), {ai.sum()} in AI folders ({(ai & y).sum()} picked)")

    # A posted image is usually a different asset from the generation it came from (the DeviantArt copy versus the
    # PNG in the outputs folder), so generations that are near-copies of a pick count as picked too.
    near = near_copies(X, y, ai & ~y, a.near)
    y = y | near; group = np.where(near, 'near copy of a pick', group)
    log(f"taste: {near.sum()} AI outputs are near-copies (cos >= {a.near}) of a pick; {(ai & y).sum()} AI outputs picked now")

    # weight the classes evenly, so the rare picks aren't drowned out; generations that weren't picked count extra,
    # since telling those from the picks is the hard part
    w = np.where(y, 0.5 / y.sum(), 0.5 / (~y).sum()) * len(y)
    w = np.where(ai & ~y, w * a.hard, w)
    rng = np.random.default_rng(7); test = rng.random(len(ids)) < 0.2
    predict, _ = fit(X[~test], y[~test], w[~test])
    s = predict(X[test]); yt, at, gt = y[test], ai[test], group[test]
    real = yt & at & (gt != 'near copy of a pick')   # near-copies would be easy points, so they're left out here
    log(f"taste held-out AUC: all {auc(s[yt], s[~yt]):.3f}; AI outputs, picked vs not {auc(s[real], s[~yt & at]):.3f} ({real.sum()} picks)")
    for g in sorted(set(gt[yt])):
        log(f"  {g}: {auc(s[gt == g], s[~yt]):.3f} ({(gt == g).sum()} held out)")
    if a.dry: return

    predict, lin = fit(X, y, w)
    score = predict(X); pct = score.argsort().argsort() / (len(score) - 1)
    now = time.strftime('%Y-%m-%dT%H:%M:%S')
    db.execute('delete from score')
    db.executemany('insert into score values (?,?,?,?,?,?)', [(i, round(float(s), 5), round(float(p), 5), g, int(x), now)
                                                              for i, s, p, g, x in zip(ids, score, pct, group, ai)])
    db.commit()
    np.savez(STATE / 'taste-model.npz', weight=lin.weight.detach().cpu().numpy(), bias=lin.bias.detach().cpu().numpy())
    log(f"taste: scored {len(ids)}; picks' median percentile {np.median(pct[y]):.2f}, AI outputs' {np.median(pct[ai]):.2f}")

if __name__ == '__main__':
    main()
