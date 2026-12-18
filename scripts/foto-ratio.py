#!/usr/bin/env python3
"""Misura le proporzioni delle foto e le scrive in content/foto-ratio.json.

Serve al mosaico della galleria: senza le proporzioni note in anticipo, le righe si
ricalcolano mentre le immagini arrivano e la pagina salta sotto gli occhi di chi guarda.
Le foto aggiunte dopo, che qui dentro non ci sono, vengono misurate dal browser al volo.

Si rilancia dopo aver aggiunto foto:  python3 scripts/foto-ratio.py
"""
import json, os, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def paths(node, out):
    if isinstance(node, dict):
        for k, v in node.items():
            if k in ("foto", "immagini") and isinstance(v, list):
                for f in v:
                    p = f.get("immagine") if isinstance(f, dict) else (f if isinstance(f, str) else None)
                    if p: out.append(p)
            else:
                paths(v, out)
    elif isinstance(node, list):
        for x in node: paths(x, out)

def main():
    src = json.load(open(os.path.join(ROOT, "content/viaggi.json"), encoding="utf-8"))
    trips = src if isinstance(src, list) else src.get("viaggi", [])
    found = []
    paths(trips, found)

    out, missing = {}, []
    for p in sorted(set(found)):
        fp = os.path.join(ROOT, p.lstrip("/"))
        if not os.path.exists(fp):
            missing.append(p); continue
        try:
            w, h = Image.open(fp).size
        except Exception as e:
            missing.append(f"{p} ({e})"); continue
        if w and h: out[p] = round(w / h, 4)

    dest = os.path.join(ROOT, "content/foto-ratio.json")
    json.dump(out, open(dest, "w", encoding="utf-8"), ensure_ascii=False, indent=0, sort_keys=True)
    print(f"{len(out)} foto misurate in content/foto-ratio.json")
    if missing:
        print(f"{len(missing)} non trovate (le misurerà il browser):")
        for m in missing[:10]: print("  ", m)
    return 0

if __name__ == "__main__":
    sys.exit(main())
