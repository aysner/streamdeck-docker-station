# Baut die Grafiken des Bildschirmschoners „aquarium“:
#   lib/assets/aquarium-bg.png  Wasser, Sand und feste Einrichtung (Felsen, Burg, Koralle, Anemone)
#   lib/assets/aquarium.png     Atlas: Bewohner (Fische, Kugelfisch, Seepferdchen, Krabbe, Schnecke, Qualle)
#                               und bewegte Einrichtung (Seegras, Stängelpflanze, Schatzkiste zu/offen)
# und gibt die Koordinaten als JSON aus (für lib/aquarium.js).
#
# Aufruf: cd art/aquarium && python3 -I build.py ../../lib/assets > layout.json
# Quellen (KI-generiert, openai/gpt-image-2.6-sunburst über OpenRouter):
#   bg_v1.png    leeres Aquarium: Wasser mit Lichtstrahlen, Sandboden, ferne Felsen
#   deco_v1.png  Einrichtung 4 × 2: Seegras, Koralle, Burg, Kiste zu, Kiste offen, Felshöhle, Anemone, Stängelpflanze
#   fish_v1.png  Bewohner 4 × 3: Clownfisch, Doktorfisch blau, Doktorfisch gelb, Skalar, Neon, Kugelfisch,
#                Kugelfisch aufgebläht, Goldfisch, Seepferdchen, Krabbe, Schnecke, Qualle
#
# Tasten (80 × 80) bei x 0–80, 96–176, 192–272 und y 0–80, 96–176: jedes Einrichtungsstück steht ganz in einer Taste.
import sys, json
import numpy as np
from PIL import Image
from scipy import ndimage

OUT = sys.argv[1]
W, H = 272, 176
SAND = 166  # hier stehen die Dinge im Sand (Sandoberkante bei etwa 157)
KEYS_X = [(0, 80), (96, 176), (192, 272)]


def load(name):
    a = np.array(Image.open(name).convert('RGBA')).astype(np.int32)
    a[..., 3] = np.minimum(255, a[..., 3] * 255 // 254)  # Modell liefert höchstens 254
    return a


def to_img(a):
    return Image.fromarray(a.astype(np.uint8), 'RGBA')


def cells(a, cols, rows):
    """Zellen des Rasters, jeweils auf den Inhalt beschnitten; kleine Splitter (Glanzstriche) fallen weg."""
    h, w = a.shape[:2]
    out = []
    for i in range(cols * rows):
        r, c = divmod(i, cols)
        cell = a[r * h // rows:(r + 1) * h // rows, c * w // cols:(c + 1) * w // cols].copy()
        m = cell[..., 3] > 40
        lab, n = ndimage.label(m)
        sizes = ndimage.sum(m, lab, range(1, n + 1))
        keep = np.isin(lab, [j + 1 for j, s in enumerate(sizes) if s > max(60, max(sizes) * 0.02)])
        cell[~ndimage.binary_dilation(keep, iterations=2), 3] = 0
        ys, xs = np.nonzero(cell[..., 3] > 40)
        out.append(cell[ys.min():ys.max() + 1, xs.min():xs.max() + 1])
    return out


def scaled(a, *, h=None, w=None):
    s = h / a.shape[0] if h else w / a.shape[1]
    return to_img(a).resize((max(1, round(a.shape[1] * s)), max(1, round(a.shape[0] * s))), Image.LANCZOS)


def inside_key(x0, x1, what):
    assert any(k0 <= x0 and x1 <= k1 for k0, k1 in KEYS_X), f'{what} ({x0}–{x1}) liegt in einer Tastenlücke'


# ---- Hintergrund mit fester Einrichtung
bg = Image.open('bg_v1.png').convert('RGBA').resize((W, H), Image.LANCZOS)
deco = cells(load('deco_v1.png'), 4, 2)
seaweed, coral, castle, chest, chest_open, rocks, anemone, stems = deco
FIXED = [  # (Name, Bild, Mitte x, Höhe)
    ('rocks', rocks, 52, 22),
    ('castle', castle, 140, 44),
    ('anemone', anemone, 110, 16),
    ('coral', coral, 164, 22),
]
info = {'fixed': {}}
for name, a, cx, h in FIXED:
    img = scaled(a, h=h)
    x0, y0 = round(cx - img.width / 2), SAND - img.height
    inside_key(x0, x0 + img.width, name)
    bg.alpha_composite(img, (x0, y0))
    info['fixed'][name] = [x0, y0, img.width, img.height]
bg.convert('RGB').save(f'{OUT}/aquarium-bg.png', optimize=True)

# ---- Atlas: Bewohner und bewegte Einrichtung, Größen in Tafelpixeln
fish = cells(load('fish_v1.png'), 4, 3)
SPRITES = [  # (Name, Quelle, Breite oder Höhe)
    ('clown', fish[0], {'w': 20}), ('blueTang', fish[1], {'w': 23}), ('yellowTang', fish[2], {'w': 19}),
    ('angel', fish[3], {'h': 25}), ('neon', fish[4], {'w': 11}), ('puffer', fish[5], {'w': 18}),
    ('puffed', fish[6], {'w': 22}), ('goldfish', fish[7], {'w': 23}), ('seahorse', fish[8], {'h': 22}),
    ('crab', fish[9], {'w': 17}), ('snail', fish[10], {'w': 13}), ('jelly', fish[11], {'h': 24}),
    ('seaweed', seaweed, {'h': 62}), ('stems', stems, {'h': 56}), ('chest', chest, {'w': 24}), ('chestOpen', chest_open, {'w': 24}),
]
imgs = [(name, scaled(a, **size)) for name, a, size in SPRITES]
atlas = Image.new('RGBA', (sum(i.width + 1 for _, i in imgs), max(i.height for _, i in imgs)))
x = 0
info['sprites'] = {}
for name, img in imgs:
    atlas.alpha_composite(img, (x, 0))
    info['sprites'][name] = [x, 0, img.width, img.height]
    x += img.width + 1
atlas.save(f'{OUT}/aquarium.png', optimize=True)

# Bewegte Einrichtung: Fußpunkt (Mitte unten) – ebenfalls ganz in einer Taste
MOVING = {'seaweed': (14, SAND + 1), 'stems': (253, SAND + 1), 'chest': (224, SAND + 1)}
info['moving'] = {}
for name, (cx, bottom) in MOVING.items():
    w = info['sprites'][name][2]
    inside_key(round(cx - w / 2), round(cx + w / 2), name)
    info['moving'][name] = [cx, bottom]
print(json.dumps(info))
