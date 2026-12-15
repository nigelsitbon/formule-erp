# Génère le schéma : python3 docs/bible/schemas/gen.py docs/bible/schemas/architecture-et-base  (contenu dans model.py)
import json, sys, random, html
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import ARCH, ZONES, TABLES, REL
OUT = sys.argv[1]
random.seed(7)
els = []
svg = []
def nid(): return ''.join(random.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(16))
def base(t, x, y, w, h, **k):
    e = {"id": k.pop('id', nid()), "type": t, "x": x, "y": y, "width": w, "height": h, "angle": 0,
         "strokeColor": k.pop('stroke', '#1e1e1e'), "backgroundColor": k.pop('bg', 'transparent'), "fillStyle": "solid",
         "strokeWidth": k.pop('sw', 2), "strokeStyle": k.pop('style', 'solid'), "roughness": 0, "opacity": k.pop('opacity', 100),
         "groupIds": [], "frameId": None, "roundness": k.pop('round', {"type": 3}), "seed": random.randint(1, 2**30),
         "version": 1, "versionNonce": random.randint(1, 2**30), "isDeleted": False, "boundElements": k.pop('bound', None),
         "updated": 1765800000000, "link": None, "locked": False}
    e.update(k); return e
def text(x, y, t, size=16, color='#1e1e1e', bold=False, cont=None, w=None):
    lines = t.split('\n'); lh = 1.25
    width = w or max(len(l) for l in lines) * size * 0.55
    e = base('text', x, y, width, len(lines) * size * lh, stroke=color, round=None, text=t, fontSize=size, fontFamily=2,
             textAlign='left', verticalAlign='top', containerId=cont, originalText=t, autoResize=True, lineHeight=lh, baseline=size)
    els.append(e)
    for i, l in enumerate(lines):
        svg.append(f'<text x="{x}" y="{y + size*(i*lh+0.95)}" font-size="{size}" fill="{color}" font-weight="{"700" if (bold and i==0) else "400"}">{html.escape(l)}</text>')
    return e
def rect(x, y, w, h, bg, stroke, dashed=False, sw=2, opacity=100):
    e = base('rectangle', x, y, w, h, bg=bg, stroke=stroke, sw=sw, style='dashed' if dashed else 'solid', opacity=opacity)
    els.append(e)
    svg.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="{bg}" fill-opacity="{opacity/100}" stroke="{stroke}" stroke-width="{sw}"{" stroke-dasharray=\"8 6\"" if dashed else ""}/>')
    return e
boxes = {}
def card(key, x, y, w, h, bg, stroke, title, lines, dashed, tsize=19, lsize=16):
    r = rect(x, y, w, h, bg, stroke, dashed)
    text(x + 14, y + 12, title, tsize, '#1e1e1e', True)
    if lines: text(x + 14, y + 16 + tsize * 1.4, '\n'.join(lines), lsize, '#343a40')
    boxes[key] = (x, y, w, h, r)
def arrow(a, b, label='', color='#495057', force=None):
    ax, ay, aw, ah, ra = boxes[a]; bx, by, bw, bh, rb = boxes[b]
    acx, acy, bcx, bcy = ax + aw/2, ay + ah/2, bx + bw/2, by + bh/2
    dx, dy = bcx - acx, bcy - acy
    if force == 'h' or (force is None and abs(dx) * ah > abs(dy) * aw):   # horizontal
        sx = ax + aw if dx > 0 else ax; ex = bx if dx > 0 else bx + bw
        sy = ey = (max(ay, by) + min(ay + ah, by + bh)) / 2 if (min(ay+ah, by+bh) - max(ay, by)) > 20 else None
        if sy is None: sy, ey = acy, bcy
        if force == 'h': sy = acy
        fa, fb = ([1, (sy-ay)/ah], [0, (ey-by)/bh]) if dx > 0 else ([0, (sy-ay)/ah], [1, (ey-by)/bh])
    else:
        sy = ay + ah if dy > 0 else ay; ey = by if dy > 0 else by + bh
        ov = min(ax+aw, bx+bw) - max(ax, bx)
        sx = ex = (max(ax, bx) + min(ax+aw, bx+bw)) / 2 if ov > 20 else None
        if sx is None: sx, ex = acx, bcx
        fa, fb = ([(sx-ax)/aw, 1], [(ex-bx)/bw, 0]) if dy > 0 else ([(sx-ax)/aw, 0], [(ex-bx)/bw, 1])
    e = base('arrow', sx, sy, ex - sx, ey - sy, stroke=color, round={"type": 2}, points=[[0, 0], [ex - sx, ey - sy]],
             lastCommittedPoint=None, startBinding={"elementId": ra['id'], "focus": 0, "gap": 4, "fixedPoint": fa},
             endBinding={"elementId": rb['id'], "focus": 0, "gap": 4, "fixedPoint": fb}, startArrowhead=None, endArrowhead='arrow', elbowed=False)
    els.append(e)
    for r in (ra, rb): r['boundElements'] = (r['boundElements'] or []) + [{"id": e['id'], "type": "arrow"}]
    svg.append(f'<line x1="{sx}" y1="{sy}" x2="{ex}" y2="{ey}" stroke="{color}" stroke-width="2" marker-end="url(#ah)"/>')
    if label:
        mx, my = (sx + ex) / 2, (sy + ey) / 2
        svg.append(f'<rect x="{mx-len(label)*4.5-6}" y="{my-11}" width="{len(label)*9+12}" height="22" rx="4" fill="#fff"/>')
        text(mx - len(label) * 4.5, my - 9, label, 15, '#495057')

# --- Titre général
text(0, -110, "Formule ERP : architecture et base de données", 34, '#1e1e1e', True)
text(0, -60, "15/12/2026 · pointillés = à créer pour la bascule LSDS du 13-14 mars 2027 · chaque table porte brand_id (isolation par marque)", 18, '#495057')
# --- Architecture
text(0, 20, ARCH['title'], 26, '#1e1e1e', True)
for (k, x, y, w, h, bg, st, t, lines, d) in ARCH['boxes']:
    card(k, x, y + 40, w, h, bg, st, t, lines, d)
for a, b, l in ARCH['arrows']: arrow(a, b, l, force='h' if b in ('lg','shop','compta','pa') else None)
# --- Base
OY = 900
text(0, OY - 60, "2. Base de données : tenants, tiers, articles, sous-articles, dépôts, documents et statuts", 26, '#1e1e1e', True)
for (k, x, y, w, h, bg, st, t) in ZONES:
    rect(x, OY + y, w, h, bg, st, dashed=(k == 'z_todo'), sw=1)
    text(x + 16, OY + y + 12, t, 20, st, True)
def tbl_h(lines): return 58 + len(lines) * 20 + 10
for (k, x, y, w, t, lines, d) in TABLES:
    card(k, x, OY + y + 40, w, tbl_h(lines), '#ffffff' if not d else '#f8f9fa', '#495057' if not d else '#868e96', t, lines, d, tsize=17, lsize=15)
for a, b in REL: arrow(a, b, '', '#868e96')
# --- Sortie
minx = min(e['x'] for e in els) - 40; miny = min(e['y'] for e in els) - 40
maxx = max(e['x'] + abs(e['width']) for e in els) + 40; maxy = max(e['y'] + abs(e['height']) for e in els) + 40
doc = {"type": "excalidraw", "version": 2, "source": "https://excalidraw.com", "elements": els,
       "appState": {"gridSize": None, "viewBackgroundColor": "#ffffff"}, "files": {}}
json.dump(doc, open(OUT + '.excalidraw', 'w'), ensure_ascii=False)
W, H = maxx - minx, maxy - miny
open(OUT + '.svg', 'w').write(f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="{minx} {miny} {W} {H}" width="{W}" height="{H}" font-family="Helvetica, Arial, sans-serif">
<defs><marker id="ah" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="#495057"/></marker></defs>
<rect x="{minx}" y="{miny}" width="{W}" height="{H}" fill="#fff"/>
''' + '\n'.join(svg) + '\n</svg>')
print(W, H, len(els))
