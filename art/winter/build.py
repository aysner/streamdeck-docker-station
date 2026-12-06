# Baut die Grafiken des Bildschirmschoners „winter“:
#   lib/assets/winter-land.png     Landschaft (Hintergrund + Gebäude, Himmel transparent)
#   lib/assets/winter-windows.png  Maske der Fenster (werden abends vom Programm beleuchtet)
#   lib/assets/winter.png          Figuren-Atlas
# und gibt die Koordinaten (Fenster, Christbaumkugeln, Schornsteine, Dachkanten, Hang …) als JSON aus.
#
# Aufruf: python3 -I build.py ../../lib/assets
# Quellen (KI-generiert, openai/gpt-image-2.6-sunburst über OpenRouter):
#   bg_v2.png   Hintergrund ohne Dorf    bld_v1.png  Kapelle, Christbaum, 4 Häuser (Fenster magenta, Kugeln cyan)
#   w_*.png     Figuren
#
# Die Gebäude werden so aufgestellt, dass jedes ganz in einer Taste steht: Die Tasten (80 × 80) liegen bei
# x 0–80, 96–176, 192–272 und y 0–80, 96–176; die 16 px breiten Zwischenräume sieht man am Gerät nicht.
import sys, json
import numpy as np
from PIL import Image
from scipy import ndimage

OUT = sys.argv[1]
W, H = 272, 176


def load(name):
    a = np.array(Image.open(name + '.png').convert('RGBA')).astype(np.int32)
    a[..., 3] = np.minimum(255, a[..., 3] * 255 // 254)  # Modell liefert höchstens 254
    return a


def keyed(a):
    mag = (a[..., 0] > 200) & (a[..., 1] < 90) & (a[..., 2] > 200) & (a[..., 3] > 100)
    cya = (a[..., 0] < 90) & (a[..., 1] > 200) & (a[..., 2] > 200) & (a[..., 3] > 100)
    mag = ndimage.binary_dilation(mag, iterations=2) & (a[..., 3] > 100)  # Kantenpixel mitnehmen
    cya = ndimage.binary_dilation(cya, iterations=2) & (a[..., 3] > 100)
    b = a.copy()
    b[mag, :3] = [42, 52, 82]  # unbeleuchtetes Fensterglas
    b[cya, :3] = [150, 40, 50]  # Christbaumkugeln (rot), die Lichter malt das Programm
    return b, mag, cya


def to_img(a):
    return Image.fromarray(a.astype(np.uint8), 'RGBA')


def to_mask(m, size):
    return Image.fromarray((m * 255).astype(np.uint8)).resize(size, Image.BOX)


# ---- Hintergrund
bg_full = load('bg_v2')
BH, BW = bg_full.shape[:2]
land = to_img(bg_full).resize((W, H), Image.LANCZOS)

# Hang (rechts): oberste dunkle Umrisslinie je Spalte, in voller Auflösung
dark = (bg_full[..., 0] < 120) & (bg_full[..., 1] < 90) & (bg_full[..., 2] < 80) & (bg_full[..., 3] > 200)
y_lo = int(BH * 0.70)
hill_top = {}
for x in range(int(BW * 0.66), BW):
    col = np.nonzero(dark[y_lo:int(BH * 0.97), x])[0]
    if len(col):
        hill_top[x] = col[0] + y_lo

# ---- Gebäude: Zellen des Bogens ausschneiden
sheet = load('bld_v1')
SH, SW = sheet.shape[:2]
NAMES = ['chapel', 'tree', 'chalet', 'white', 'cottage', 'hut']
parts = {}
for i, name in enumerate(NAMES):
    r, c = divmod(i, 3)
    cell = sheet[r * SH // 2:(r + 1) * SH // 2, c * SW // 3:(c + 1) * SW // 3].copy()
    m = cell[..., 3] > 40
    lab, n = ndimage.label(m)
    sizes = ndimage.sum(m, lab, range(1, n + 1))
    keep = np.isin(lab, [j + 1 for j, s in enumerate(sizes) if s > max(sizes) * 0.003])
    cell[~ndimage.binary_dilation(keep, iterations=2), 3] = 0
    ys, xs = np.nonzero(cell[..., 3] > 40)
    parts[name] = cell[ys.min():ys.max() + 1, xs.min():xs.max() + 1]

# Aufstellung: Name, Mitte x, Fußlinie y, Höhe in Tafel-px (alles hinter der Straße bei y ≈ 138)
LAYOUT = [
    ('white', 30, 136, 33),     # Taste unten links
    ('tree', 62, 140, 42),
    ('cottage', 117, 136, 31),  # Taste unten Mitte
    ('chapel', 152, 136, 38),
    ('chalet', 207, 136, 33),   # Taste unten rechts
    ('hut', 232, 136, 30),
]
KEYS_X = [(0, 80), (96, 176), (192, 272)]
win_full = np.zeros((H, W))
bulb_full = np.zeros((H, W))
info = {'chimneys': [], 'eaves': [], 'buildings': {}}
for name, cx, base, h in LAYOUT:
    src, mag, cya = keyed(parts[name])
    sh, sw = src.shape[:2]
    s = h / sh
    w = max(1, round(sw * s))
    x0 = round(cx - w / 2)
    y0 = base - h
    key = [k for k in KEYS_X if k[0] <= x0 and x0 + w <= k[1]]
    assert key and y0 >= 96, f'{name} liegt nicht ganz in einer Taste: x {x0}–{x0 + w}, y {y0}–{base}'
    small = to_img(src).resize((w, h), Image.LANCZOS)
    land.alpha_composite(small, (x0, y0))
    for full, m in ((win_full, mag), (bulb_full, cya)):
        full[y0:base, x0:x0 + w] = np.maximum(full[y0:base, x0:x0 + w], np.array(to_mask(m, (w, h))))
    info['buildings'][name] = [x0, y0, w, h]
    if name in ('white', 'chalet', 'cottage', 'hut'):
        # Schornstein: höchster Punkt in der rechten Hälfte
        al = src[..., 3] > 128
        right = al[:, sw // 2:]
        top = np.argmax(right.any(1))
        xs = np.nonzero(right[top])[0] + sw // 2
        info['chimneys'].append([round(x0 + xs.mean() * s, 1), round(y0 + top * s, 1)])
        # Dachkanten: unterster Dachpunkt links und rechts (bei 45 % der Höhe)
        row = int(sh * 0.45)
        xs = np.nonzero(al[row])[0]
        info['eaves'] += [[round(x0 + xs.min() * s + 1), round(y0 + row * s)], [round(x0 + xs.max() * s - 1), round(y0 + row * s)]]
    if name == 'tree':
        info['treeStar'] = [round(x0 + w / 2, 1), y0 + 4]

# Hang wieder vor die Häuser legen
hill = Image.new('RGBA', (BW, BH))
hm = np.zeros((BH, BW), bool)
for x, y in hill_top.items():
    hm[y:, x] = True
hill_px = bg_full.copy()
hill_px[~hm, 3] = 0
hill_small = to_img(hill_px).resize((W, H), Image.LANCZOS)
land.alpha_composite(hill_small)
land.save(f'{OUT}/winter-land.png', optimize=True)

wm = win_full.astype(int)
wm[np.array(hill_small)[..., 3] > 128] = 0
Image.fromarray(np.dstack([np.full((H, W), 255), np.full((H, W), 255), np.full((H, W), 255), wm]).astype(np.uint8), 'RGBA').save(f'{OUT}/winter-windows.png', optimize=True)
lab, n = ndimage.label(wm > 40)
windows = []
for sl in ndimage.find_objects(lab):
    y, x = sl
    windows.append([x.start, y.start, x.stop - x.start, y.stop - y.start])
windows.sort(key=lambda r: r[0])
lab, n = ndimage.label(bulb_full > 30)
bulbs = [[round(float(c[1]), 1), round(float(c[0]), 1)] for c in ndimage.center_of_mass(bulb_full, lab, range(1, n + 1))]
bulbs.sort(key=lambda p: p[1])

# Hang als Linie in Tafel-px (für den Rodler)
hill_line = []
for px in range(178, 270, 6):
    xs = [x for x in hill_top if abs(x * W / BW - px) < 1.5]
    if xs:
        hill_line.append([px, round(float(np.median([hill_top[x] for x in xs])) * H / BH, 1)])

# ---- Figuren
SHEETS = [
    ('w_fox', [0.05] * 6, ['fox1', 'fox2', 'fox3', 'fox4', 'foxSit', 'foxSniff']),
    ('w_kids', [0.04] * 6, ['sled', 'pull1', 'pull2', 'skate1', 'skate2', 'push']),
    ('w_sleigh', [0.064] * 3 + [0.043] * 3, ['sleigh1', 'sleigh2', 'sleigh3', 'snow1', 'snow2', 'snow3']),
    ('w_folk', [0.036] * 4 + [0.05] * 2, ['krampus1', 'krampus2', 'nikolo1', 'nikolo2', 'angel1', 'angel2']),
]
CENTER = {'angel1', 'angel2'}
tiles = []
for sheet_name, scales, names in SHEETS:
    im = load(sheet_name)
    h, w = im.shape[:2]
    for i, name in enumerate(names):
        r, c = divmod(i, 3)
        cell = im[r * h // 2:(r + 1) * h // 2, c * w // 3:(c + 1) * w // 3].copy()
        m = cell[..., 3] > 40
        lab, n = ndimage.label(m)
        sizes = ndimage.sum(m, lab, range(1, n + 1))
        keep = np.isin(lab, [j + 1 for j, s in enumerate(sizes) if s > max(80, max(sizes) * 0.003)])
        cell[~ndimage.binary_dilation(keep, iterations=2), 3] = 0
        ys, xs = np.nonzero(cell[..., 3] > 40)
        x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
        s = scales[i]
        crop = to_img(cell[y0:y1, x0:x1])
        sw, sh = max(1, round((x1 - x0) * s)), max(1, round((y1 - y0) * s))
        small = crop.resize((sw, sh), Image.LANCZOS)
        tiles.append((name, small, sw / 2, sh / 2 if name in CENTER else sh))
atlas = Image.new('RGBA', (sum(t[1].width + 1 for t in tiles), max(t[1].height for t in tiles)))
x = 0
frames = {}
for name, img, ax, ay in tiles:
    atlas.alpha_composite(img, (x, 0))
    frames[name] = [x, 0, img.width, img.height, round(ax, 1), round(ay, 1)]
    x += img.width + 1
atlas.save(f'{OUT}/winter.png', optimize=True)

print(json.dumps({'windows': windows, 'bulbs': bulbs, 'hill': hill_line, **info, 'frames': frames}))
