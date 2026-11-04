#!/usr/bin/env python3
"""
Turns the stored scores into Immich tags, by percentile across the library:
  Taste/5, Aesthetic/5   the top 5%
  Taste/4, Aesthetic/4   the next 10%
  Taste/3, Aesthetic/3   the next 20%
and nothing below that. Scores come from immich_taste.py (taste.sqlite) and immich_aesthetic.py (aesthetic.sqlite).
It remembers what it tagged (score-tags.sqlite), so after a retrain only images whose band changed are touched.

  python3 immich_score_tags.py [--dry]
"""
import argparse, sqlite3, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from immich_enrich import STATE, api, log   # noqa: E402

BANDS = [(0.95, '5'), (0.85, '4'), (0.65, '3')]   # lowest percentile in each band

def band(pct):
    return next((b for lo, b in BANDS if pct >= lo), None)

def percentiles(db, sql):
    rows = db.execute(sql).fetchall()
    order = sorted(range(len(rows)), key=lambda k: rows[k][1])
    n = max(len(rows) - 1, 1)
    return {rows[k][0]: r / n for r, k in enumerate(order)}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--dry', action='store_true'); a = ap.parse_args()
    want = {}   # asset id -> {'Taste': '5', 'Aesthetic': '3'}
    for kind, f, sql in (('Taste', 'taste.sqlite', 'select id, score from score'),
                         ('Aesthetic', 'aesthetic.sqlite', 'select id, score from score')):
        if not (STATE / f).exists(): continue
        for i, p in percentiles(sqlite3.connect(STATE / f), sql).items():
            b = band(p)
            if b: want.setdefault(i, {})[kind] = b
    db = sqlite3.connect(STATE / 'score-tags.sqlite')
    db.execute('create table if not exists tagged (id text, kind text, band text, primary key (id, kind))')
    have = {}
    for i, k, b in db.execute('select id, kind, band from tagged'): have.setdefault(i, {})[k] = b

    add, remove = {}, {}   # tag name -> asset ids
    for i in set(want) | set(have):
        w, h = want.get(i, {}), have.get(i, {})
        for k in set(w) | set(h):
            if w.get(k) == h.get(k): continue
            if h.get(k): remove.setdefault(f'{k}/{h[k]}', []).append(i)
            if w.get(k): add.setdefault(f'{k}/{w[k]}', []).append(i)
    log(f"score tags: {sum(map(len, add.values()))} to add, {sum(map(len, remove.values()))} to take off"
        f" ({', '.join(f'{t} +{len(v)}' for t, v in sorted(add.items()))})")
    if a.dry or not (add or remove): return

    s, tags = api('GET', '/api/tags'); ids = {t['value']: t['id'] for t in tags}
    new = sorted(t for t in add if t not in ids)
    if new:
        s, made = api('PUT', '/api/tags', {'tags': new})
        for t in made: ids[t['value']] = t['id']
    for t, aids in remove.items():
        for b in range(0, len(aids), 500): api('DELETE', f'/api/tags/{ids[t]}/assets', {'ids': aids[b:b + 500]})
    # Immich rewrites an asset's sidecar per tagging call, so each asset gets all its new tags in one call
    per_asset = {}
    for t, aids in add.items():
        for i in aids: per_asset.setdefault(i, []).append(ids[t])
    def one(item):
        i, tids = item
        s, _ = api('PUT', '/api/tags/assets', {'tagIds': tids, 'assetIds': [i]})
        return i, s == 200
    t0 = time.time()
    with ThreadPoolExecutor(8) as p: failed = {i for i, ok in p.map(one, per_asset.items()) if not ok}
    # an image whose tagging failed keeps its old record, so the next run tries it again
    final = {i: (have.get(i, {}) if i in failed else w) for i, w in want.items()}
    db.execute('delete from tagged')
    db.executemany('insert into tagged values (?,?,?)', [(i, k, b) for i, w in final.items() for k, b in w.items()])
    db.commit()
    log(f"score tags: tagged {len(per_asset) - len(failed)}/{len(per_asset)} images in {(time.time() - t0) / 60:.0f} min")

if __name__ == '__main__':
    main()
