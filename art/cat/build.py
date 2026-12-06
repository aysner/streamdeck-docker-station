# Baut die Grafiken des Bildschirmschoners „cat“ (Katze im Wohnzimmer):
#   lib/assets/cat-room.png    Zimmer mit Möbeln; das Fensterglas ist durchsichtig (dahinter malt das Programm den Himmel)
#   lib/assets/cat-props.png   bewegliche Dinge: Tasse, Wollknäuel, Vorderwand des Katzenkorbs
#   lib/assets/cat.png         Katzen-Atlas: alle Bilder aus cat.png plus die neuen (Gähnen, Kratzen …)
# und gibt Koordinaten und Atlas-Einträge als JSON aus.
#
# Aufruf: python3 -I build.py ../../lib/assets
# Quellen (KI-generiert, openai/gpt-image-2.6-sunburst über OpenRouter):
#   room_v1.png    leere Wand mit Regal, Vertäfelung und Dielenboden
#   props_v1.png   Fenster (Glas magenta), Stehlampe, Katzenkorb, Kratzbaum, Bücher, Tasse, Wollknäuel, Teppich
#   cat_moves.png  neue Katzenbilder (Gähnen, Kopf schief, Tatze, Kratzen ×2, Ohrzucken)
#   cat_idle.png, cat_base.png  ältere Katzenbögen, nur als Stilvorlage
#   cat.png        Atlas der ersten Katze (früherer Effekt „cat“), Grundlage von lib/assets/cat.png
#   clock.png, fish-picture.png  Wanduhr und Goldfischbild (aus der ersten Katze), ins Zimmer gemalt
#   cat_front.png, cat_front_walk.png  die Katze von vorne (vierte Wand)
#   cat_jump.png   Sprung aufs Regal (zielen, abstoßen, steigen, greifen, landen) und hinunter
#   window.png, window-thick.png  Fenster der ersten Katze, nicht mehr verwendet
#
# Tasten (80 × 80) bei x 0–80, 96–176, 192–272 und y 0–80, 96–176: jedes Möbelstück steht ganz in einer Taste.
import sys, json
import numpy as np
from PIL import Image
from scipy import ndimage

OUT = sys.argv[1]
ART = '.'  # Quellbilder (hier in art/cat/)
W, H = 272, 176
FLOORS = [72, 168]  # Laufhöhe der Katze: Regal (oben), Boden (unten)


def load(name):
    a = np.array(Image.open(name).convert('RGBA')).astype(np.int32)
    a[..., 3] = np.minimum(255, a[..., 3] * 255 // 254)  # Modell liefert höchstens 254
    return a


def to_img(a):
    return Image.fromarray(a.astype(np.uint8), 'RGBA')


def cells(a, cols, rows):
    h, w = a.shape[:2]
    out = []
    for i in range(cols * rows):
        r, c = divmod(i, cols)
        cell = a[r * h // rows:(r + 1) * h // rows, c * w // cols:(c + 1) * w // cols].copy()
        m = cell[..., 3] > 40
        lab, n = ndimage.label(m)
        sizes = ndimage.sum(m, lab, range(1, n + 1))
        keep = np.isin(lab, [j + 1 for j, s in enumerate(sizes) if s > max(60, max(sizes) * 0.003)])
        cell[~ndimage.binary_dilation(keep, iterations=2), 3] = 0
        ys, xs = np.nonzero(cell[..., 3] > 40)
        out.append(cell[ys.min():ys.max() + 1, xs.min():xs.max() + 1])
    return out


# ---- Wand: abschnittsweise auf die Laufhöhen gestreckt (Bildzeile → Tafelzeile)
room_src = Image.open('room_v1.png').convert('RGBA')
RW, RH = room_src.size
BANDS = [(0, 440, 0, 72),      # Tapete oben bis zur Regaloberkante
         (440, 478, 72, 80),   # Vorderkante des Regals
         (478, 547, 80, 96),   # Lücke zwischen den Tastenreihen (unsichtbar)
         (547, 712, 96, 124),  # Tapete unten
         (712, 898, 124, 155),  # Vertäfelung
         (898, 928, 155, 159),  # Sockelleiste
         (928, RH, 159, H)]    # Dielenboden: die Katze steht bei y 168 mittendrin
room = Image.new('RGBA', (W, H))
for y0, y1, t0, t1 in BANDS:
    room.alpha_composite(room_src.crop((0, y0, RW, y1)).resize((W, t1 - t0), Image.LANCZOS), (0, t0))

KEYS_X = [(0, 80), (96, 176), (192, 272)]
KEYS_Y = [(0, 80), (96, 176)]


def place(img, cx, bottom, *, h=None, w=None, check=True):
    """Bild mit Fußpunkt (cx, bottom) auf Höhe h oder Breite w verkleinern; liefert (Bild, x0, y0)."""
    s = h / img.shape[0] if h else w / img.shape[1]
    sw, sh = max(1, round(img.shape[1] * s)), max(1, round(img.shape[0] * s))
    x0, y0 = round(cx - sw / 2), bottom - sh
    if check:
        ok = any(a <= x0 and x0 + sw <= b for a, b in KEYS_X) and any(a <= y0 and bottom <= b for a, b in KEYS_Y)
        assert ok, f'liegt nicht ganz in einer Taste: x {x0}–{x0 + sw}, y {y0}–{bottom}'
    return to_img(img).resize((sw, sh), Image.LANCZOS), x0, y0, s


props = cells(load('props_v1.png'), 4, 2)
window, lamp, basket, post, books, mug, yarn, rug = props
info = {}

# Teppich (unten Mitte, auf dem Boden)
im, x, y, _ = place(rug, 136, 175, w=76)
im = im.resize((im.width, 9), Image.LANCZOS)  # flach gedrückt: liegt auf dem Boden statt an der Wand zu kleben
room.alpha_composite(im, (x, 175 - 9))

# Wanduhr (oben links, Zeiger malt das Programm) und Goldfisch-Bild (oben Mitte) aus den bisherigen Grafiken
clock = Image.open(f'{ART}/clock.png').convert('RGBA')
info['clock'] = [40, 30]
room.alpha_composite(clock, (40 - clock.width // 2, 30 - clock.height // 2))
pic = Image.open(f'{ART}/fish-picture.png').convert('RGBA')
room.alpha_composite(pic, (124 - pic.width // 2, 10))

# Fenster (oben rechts): Fensterbank auf dem Regal, Glas durchsichtig
glass = (window[..., 0] > 200) & (window[..., 1] < 90) & (window[..., 2] > 200) & (window[..., 3] > 100)
glass = ndimage.binary_dilation(glass, iterations=2) & (window[..., 3] > 100)
win = window.copy()
win[glass, 3] = 0
im, x, y, s = place(win, 232, 73, w=60)
room.alpha_composite(im, (x, y))
gm = np.array(Image.fromarray((glass * 255).astype(np.uint8)).resize(im.size, Image.BOX)) > 100
ys, xs = np.nonzero(gm)
info['pane'] = [int(x + xs.min()), int(y + ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)]
mask = Image.new('RGBA', (W, H))
mask.paste(Image.fromarray(np.dstack([np.full(gm.shape, 255)] * 3 + [gm * 255]).astype(np.uint8), 'RGBA'), (x, y))
mask.save(f'{OUT}/cat-sky.png', optimize=True)

# Bücher mit Pflanze auf dem Regal (oben Mitte, rechts vom Bild)
im, x, y, _ = place(books, 157, 73, h=21)
room.alpha_composite(im, (x, y))

# Stehlampe (unten links, hinter der Schüssel), Kratzbaum (unten rechts), Katzenkorb (unten Mitte)
im, x, y, s = place(lamp, 66, 165, h=67)
room.alpha_composite(im, (x, y))
info['lampShade'] = [66, y + round(lamp.shape[0] * 0.09 * s)]
im, x, y, _ = place(post, 215, 169, h=56)
room.alpha_composite(im, (x, y))
info['post'] = [x, y, im.width, im.height]
im, x, y, _ = place(basket, 136, 173, w=46)
room.alpha_composite(im, (x, y))
info['basket'] = [x, y, im.width, im.height]
split = round(im.height * 0.5)  # Vorderwand des Korbs: wird über die schlafende Katze gemalt
basket_front = im.crop((0, split, im.width, im.height))
info['basketFront'] = [x, y + split]

# Fensterglas durchsichtig machen (dahinter malt das Programm den Himmel)
r = np.array(room)
r[np.array(mask)[..., 3] > 0, 3] = 0
room = Image.fromarray(r, 'RGBA')
room.save(f'{OUT}/cat-room.png', optimize=True)

# ---- Bewegliche Dinge
mug_im, *_ = place(mug, 0, 0, h=11, check=False)
yarn_im, *_ = place(yarn, 0, 0, h=10, check=False)
tiles = [('mug', mug_im), ('yarn', yarn_im), ('basketFront', basket_front)]
atlas = Image.new('RGBA', (sum(t.width + 1 for _, t in tiles), max(t.height for _, t in tiles)))
x = 0
info['props'] = {}
for name, img in tiles:
    atlas.alpha_composite(img, (x, 0))
    info['props'][name] = [x, 0, img.width, img.height]
    x += img.width + 1
atlas.save(f'{OUT}/cat-props.png', optimize=True)

# ---- Katze: neue Bilder an cat.png anhängen, gleich groß wie das Sitzbild „sitIdle“ (54 px hoch)
moves = cells(load('cat_moves.png'), 3, 2)
NAMES = ['yawn', 'headTilt', 'swipe', 'scratch1', 'scratch2', 'sitEar']
scale = 54 / moves[5].shape[0]  # Ohrzucken: gleiche Haltung wie sitIdle
old = Image.open(f'{ART}/cat.png').convert('RGBA')
new = []
for name, cell in zip(NAMES, moves):
    sw, sh = round(cell.shape[1] * scale), round(cell.shape[0] * scale)
    img = to_img(cell).resize((sw, sh), Image.LANCZOS)
    al = np.array(img)[..., 3] > 100
    low = al[int(sh * 0.8):]  # Anker: Mitte der Pfoten bzw. des Hinterteils am Boden
    ax = float(np.nonzero(low)[1].mean()) if low.any() else sw / 2
    if name not in ('scratch1', 'scratch2'):
        # Sitzbilder: Rücken (linker Rand) bleibt, wo er ist – sonst springt der Körper, wenn die Tatze vorschnellt
        ax = round(moves[5].shape[1] * scale) / 2
    new.append((name, img, round(ax, 1), sh))
# Von vorne (art/cat/cat_front.png): die Katze „durchbricht die vierte Wand“ und kratzt an den Tasten.
# Zelle 5 gleicht Zelle 4 zu sehr – das Kratzen mit der anderen Tatze ist Zelle 4 gespiegelt.
front = cells(load('cat_front.png'), 3, 2)
fscale = 54 / front[0].shape[0]  # von vorne sitzend so hoch wie seitlich sitzend
# Dazu Gehen auf den Betrachter zu (art/cat/cat_front_walk.png), im selben Maßstab
walk = cells(load('cat_front_walk.png'), 3, 2)
print('Höhen frontSit / fsitDown (Quelle):', front[0].shape[0], walk[5].shape[0], file=sys.stderr)
FRONT = [('frontSit', front, 0, False), ('meow', front, 1, False), ('paws', front, 2, False), ('scrL', front, 3, False),
         ('scrR', front, 3, True), ('boop', front, 5, False), ('fstand', walk, 0, False), ('fwalk1', walk, 1, False),
         ('fwalk2', walk, 2, False), ('fwalk3', walk, 3, False), ('fwalk4', walk, 4, False), ('fsitDown', walk, 5, False)]
for name, sheet, idx, flip in FRONT:
    cell = sheet[idx][:, ::-1] if flip else sheet[idx]
    sw, sh = round(cell.shape[1] * fscale), round(cell.shape[0] * fscale)
    img = to_img(np.ascontiguousarray(cell)).resize((sw, sh), Image.LANCZOS)
    px = np.array(img).astype(int)
    # Anker: Mitte des cremefarbenen Bauchs (bleibt stehen, auch wenn Tatzen oder Schwanz zur Seite gehen)
    belly = (px[..., 0] > 235) & (px[..., 1] > 210) & (px[..., 2] > 160) & (px[..., 3] > 200)
    belly[: int(sh * 0.4)] = False
    ax = float(np.nonzero(belly)[1].mean()) if belly.any() else sw / 2
    new.append((name, img, round(ax, 1), sh))
# Sprung aufs Regal wie eine echte Katze (art/cat/cat_jump.png): zielen, abstoßen, steigen, über die Kante greifen,
# landen; dazu ein Bild für den Sprung hinunter. Maßstab: das Landebild so hoch wie das alte Ducken „crouch“ (39 px).
jump = cells(load('cat_jump.png'), 3, 2)
jscale = 39 / jump[4].shape[0]
for name, cell in zip(['jumpAim', 'jumpLaunch', 'jumpRise', 'jumpReach', 'jumpLand', 'jumpDown'], jump):
    sw, sh = round(cell.shape[1] * jscale), round(cell.shape[0] * jscale)
    img = to_img(cell).resize((sw, sh), Image.LANCZOS)
    al = np.array(img)[..., 3] > 100
    if name in ('jumpAim', 'jumpLaunch', 'jumpLand'):
        # Anker bei den Pfoten am Boden (Schwanz links nicht mitzählen)
        low = al[int(sh * 0.9):, int(sw * 0.3):]
        ax = float(np.nonzero(low)[1].mean()) + int(sw * 0.3) if low.any() else sw / 2
    else:
        ax = sw / 2  # in der Luft: Mitte, unten
    new.append((name, img, round(ax, 1), sh))
atlas = Image.new('RGBA', (old.width + sum(t[1].width + 1 for t in new), max(old.height, *(t[1].height for t in new))))
atlas.alpha_composite(old, (0, 0))
x = old.width + 1
frames = {}
for name, img, ax, ay in new:
    atlas.alpha_composite(img, (x, 0))
    frames[name] = [x, 0, img.width, img.height, ax, ay]
    x += img.width + 1
atlas.save(f'{OUT}/cat.png', optimize=True)
info['frames'] = frames
print(json.dumps(info))
