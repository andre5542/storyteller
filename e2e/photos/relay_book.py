"""Alice instead of the relay's made-up book: the drivers in position-relay
import this module as `relay_book`. A paragraph is known by its first letters."""
import json, os, re
from collections import Counter
TITLE = "Alice in Wonderland"
_all = json.load(open(os.environ["PHOTO_BOOKS"]))
CHAPTERS = next(b["chapters"] for b in _all if b["title"] == TITLE)
PARAS = [(c + 1, p) for c, (_, ps) in enumerate(CHAPTERS) for p in ps]
_n = lambda s: re.sub(r"[^a-z]", "", s.lower())
_k = [_n(p)[:18] for _, p in PARAS]
_c = Counter(_k)
KEYS = {k: i for i, k in enumerate(_k) if len(k) == 18 and _c[k] == 1}
def marks_in(text):
    t = _n(text)
    return sorted(i for k, i in KEYS.items() if k in t)
def name_of(i):
    return f"ch{PARAS[i][0]}: {PARAS[i][1][:40]}"
