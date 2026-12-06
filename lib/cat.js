// Bildschirmschoner „cat“: eine Katze in einem gemütlichen Wohnzimmer über alle 6 Tasten.
// Neu gegenüber „cat“: KI-gemaltes Zimmer (Regal, Fenster mit Vorhängen, Stehlampe, Körbchen, Kratzbaum, Teppich),
// echte Tageszeit in Wien (Himmel im Fenster, nachts dunkel, abends brennt die Lampe, nachts ist die Katze ruhiger),
// mehr Mimik (gähnen, Kopf schief legen, Ohrzucken, Schnurr-Herzen) und Spiel mit dem Zimmer: schläft im Körbchen,
// kratzt am Kratzbaum, jagt ein Wollknäuel und schubst die Tasse vom Regal.
//
// Hervorgegangen aus der ersten Katze (früher „cat“, dann „cat2“ neben ihr), die sie ersetzt hat.
// Grafiken: lib/assets/cat*.png, gebaut von art/cat/build.py aus KI-Bildern (OpenRouter, openai/gpt-image-2.6-sunburst).
//
// Schnittstelle wie alle Effekte: cat(ctx, layout, options) liefert draw(t) mit draw.leave() und draw.done().
// options.catCalm(): Gemütlichkeit 1–3 (wie bei „cat“); options.date(): aktuelle Zeit (für Tests),
// sonst die echte Uhr bzw. CAT_TIME (ISO-Zeit, läuft ab dort weiter).

import fs from 'node:fs'
import { createCanvas, Image } from '@napi-rs/canvas'
import { FONT, KEY_SIZE } from './render.js'

const GAP = 16 // Abstand zwischen den Tasten auf der gedachten Tafel (wie in screensaver.js)
const RAD = Math.PI / 180
const rand = (min, max) => min + Math.random() * (max - min)
const pick = (list) => list[Math.floor(Math.random() * list.length)]
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const mix = (c1, c2, k) => c1.map((v, i) => Math.round(v + (c2[i] - v) * k))
const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`

function loadAsset(name) {
  const img = new Image()
  img.src = fs.readFileSync(new URL(`./assets/${name}`, import.meta.url))
  return img
}

/** Hilft beim Rechnen mit vergangener Zeit statt mit Bildern (gleiches Tempo bei jeder Bildrate). */
function clockFrom() {
  let last = 0
  return (t) => {
    const dt = Math.min(t - last, 500)
    last = t
    return dt
  }
}

// ---- Sonne und Mond über Wien (vereinfachte astronomische Formeln, auf wenige Minuten genau)
const LAT = 48.2082
const LON = 16.3738
function horizontal(lambda, date) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0
  const eps = (23.439 - 0.0000004 * n) * RAD
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda))
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda))
  const gmst = (((18.697374558 + 24.06570982441908 * n) % 24) + 24) % 24
  const h = gmst * 15 * RAD + LON * RAD - ra
  const phi = LAT * RAD
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h))
  const az = Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) + Math.PI
  return { alt: alt / RAD, az: ((az / RAD) % 360 + 360) % 360 }
}
function sunLongitude(date) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0
  const g = (357.528 + 0.9856003 * n) * RAD
  return (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD
}
const sunPosition = (date) => horizontal(sunLongitude(date), date)
function moonPosition(date) {
  const jd = date.getTime() / 86400000 + 2440587.5
  const phase = ((((jd - 2451550.1) / 29.530588853) % 1) + 1) % 1
  return { ...horizontal(sunLongitude(date) + phase * Math.PI * 2, date), phase }
}

// Himmelsfarben nach Sonnenhöhe: [Höhe, oben, Horizont]
const SKY = [
  [-18, [6, 9, 26], [14, 22, 52]],
  [-10, [12, 18, 52], [34, 40, 86]],
  [-5, [28, 38, 86], [112, 80, 128]],
  [-1, [46, 66, 126], [236, 142, 104]],
  [3, [78, 118, 194], [250, 186, 130]],
  [10, [84, 146, 224], [176, 214, 244]],
  [25, [66, 136, 240], [196, 228, 252]],
]
function skyColors(alt) {
  if (alt <= SKY[0][0]) return [SKY[0][1], SKY[0][2]]
  for (let i = 1; i < SKY.length; i++) {
    if (alt <= SKY[i][0]) {
      const k = (alt - SKY[i - 1][0]) / (SKY[i][0] - SKY[i - 1][0])
      return [mix(SKY[i - 1][1], SKY[i][1], k), mix(SKY[i - 1][2], SKY[i][2], k)]
    }
  }
  return [SKY.at(-1)[1], SKY.at(-1)[2]]
}

export function cat(ctx, { width, height }, options = {}) {
  const TAU = Math.PI * 2
  // asleep(): Bildschirm gesperrt – die Katze legt sich schlafen und schläft, bis entsperrt wird
  const { catCalm = () => 2, asleep = () => false } = options
  // Gesperrt: ganz selten aufwachen, den Platz wechseln und dort weiterschlafen (Abstand in ms; für Tests änderbar)
  const shiftEvery = options.shiftEvery ?? [8 * 60000, 25 * 60000]
  // Mitbewohner-Modus: keine Wohnung, schwarzer Hintergrund, die Katze lebt auf den freien Tasten der normalen
  // Ansicht. options.free() liefert die freien Tasten (Index 0–5: obere Reihe 0–2, untere 3–5); options.companion:
  // im Mitbewohner-Modus beginnen. Umschalten mit draw.setMode('room' | 'companion') – es bleibt dieselbe Katze.
  const freeKeys = options.free ?? null
  let companion = options.companion && freeKeys ? { free: freeKeys } : null
  let handedOver = false // Abgang aus der Wohnung beendet: sie steht auf einer freien Taste
  let leaveTarget = null // freie Taste, zu der sie beim Abgang geht
  let exitSide = 1 // auf welcher Seite sie zuletzt hinausgelaufen ist (dort kommt sie wieder herein)
  let reenterAt = 0
  let notFreeSince = null // seit wann ihre Taste nicht (mehr) frei ist
  let freeSince = null // draußen: seit wann wieder eine Taste frei ist
  let enterDelay = 0 // so lange wartet sie dann, bevor sie hereinkommt
  // Bühne (Tafel 272 × 176 px; Lagen der Möbel aus art/cat/build.py, das sie passend zu den Tasten aufstellt)
  const FLOORS = [72, 168] // Oberkante Regal (obere Reihe) und Dielenboden (untere Reihe): da stehen die Pfoten
  const HOLE_X = width - 16 // Mauseloch in der Taste unten rechts
  const BOWL_X = 22 // Wasserschüssel in der Taste unten links (Katze trinkt rechts daneben, ganz auf der Taste)
  const WINDOW_X = 232 // Fenstermitte in der Taste oben rechts
  const CLOCK_X = 40 // Mitte der Wanduhr in der Taste oben links
  const CLOCK_Y = 30
  const PANE = { x: 214, y: 19, w: 36, h: 41 } // Fensterglas
  const LAMP = { x: 66, y: 104 } // Schirm der Stehlampe (unten links)
  const POST = { x: 196, y: 113, w: 37, h: 56, col: 221 } // Kratzbaum (unten rechts); col = rechter Rand der Sisalsäule
  const BASKET = { x: 136, y: 165, fx: 113, fy: 159 } // Katzenkorb (unten Mitte): Liegehöhe, Lage der Vorderwand
  const MUG_HOME = 110 // Tasse auf dem Regal (oben Mitte)
  const startReal = process.env.CAT_TIME ? Date.parse(process.env.CAT_TIME) : NaN
  // Vorführung (--demo): alle Abläufe der Reihe nach, die Tageszeit im Zeitraffer (ab 11 Uhr, ein Tag in 10 Minuten)
  const demo = options.demo ?? false
  const demoBase = new Date().setHours(11, 0, 0, 0)
  const date = options.date ?? (() => {
    if (demo) return new Date(demoBase + now * 144)
    return Number.isNaN(startReal) ? new Date() : new Date(startReal + now)
  })
  const BLEND_MS = 110 // Überblenden am Anfang jeder Aktion (fängt kleine Sprünge zwischen Bildern ab)
  const tick = clockFrom()
  const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2)
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

  // ---- Zimmer (KI-generiert, lib/assets/cat-room.png): Wand, Regal, Möbel – das Fensterglas ist durchsichtig,
  // dahinter malt drawSky den Himmel. Dazu das Mauseloch in der Vertäfelung unten rechts.
  const room = createCanvas(width, height)
  {
    const g = room.getContext('2d')
    g.drawImage(loadAsset('cat-room.png'), 0, 0)
    g.fillStyle = '#1c130c'
    g.beginPath()
    g.moveTo(HOLE_X - 8, 160)
    g.arc(HOLE_X, 152, 8, Math.PI, 0)
    g.lineTo(HOLE_X + 8, 160)
    g.fill()
    g.strokeStyle = '#5c3a1e'
    g.lineWidth = 1.2
    g.stroke()
  }
  const pane = { ...PANE } // Fensterglas mit Maske (dort fliegen Sternschnuppen und Vögel)
  {
    const mask = createCanvas(pane.w, pane.h)
    mask.getContext('2d').drawImage(loadAsset('cat-sky.png'), pane.x, pane.y, pane.w, pane.h, 0, 0, pane.w, pane.h)
    pane.mask = mask
  }

  // Bewegliche Dinge (lib/assets/cat-props.png): [x, y, breite, höhe]
  const props = loadAsset('cat-props.png')
  const PROPS = { mug: [0, 0, 13, 11], yarn: [14, 0, 20, 10], basketFront: [35, 0, 46, 14] }
  function drawProp(name, x, y, { rot = 0, alpha = 1, ax, ay } = {}) {
    const [px, py, pw, ph] = PROPS[name]
    if (alpha <= 0.01) return
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.translate(x, y)
    if (rot) ctx.rotate(rot)
    ctx.drawImage(props, px, py, pw, ph, -(ax ?? pw / 2), -(ay ?? ph / 2), pw, ph)
    ctx.restore()
  }

  // ---- Sprites (lib/assets/cat.png): [x, y, breite, höhe, anker x, anker y] – Anker = Körpermitte auf der Bodenlinie.
  // Alle Bilder schauen nach rechts (turn2–turn6: Drehung von rechts nach links über den Betrachter).
  const sprites = loadAsset('cat.png') // = Atlas der ersten Katze (art/cat/cat.png) plus die neuen Bilder am Ende
  const FRAMES = {
    walk1: [0, 0, 55, 46, 27.8, 45.8],
    walk2: [56, 0, 54, 47, 26.2, 46.2],
    walk3: [111, 0, 56, 47, 28.5, 46.2],
    walk4: [168, 0, 53, 47, 25.6, 46.2],
    sit: [222, 0, 39, 53, 19.6, 52.9],
    sleep: [262, 0, 47, 32, 23.3, 31.6],
    stretch: [310, 0, 59, 52, 29.7, 51.5],
    back: [370, 0, 63, 37, 31.7, 36],
    leap: [434, 0, 64, 40, 32.2, 39.3],
    crouch: [499, 0, 58, 39, 28.8, 38.4],
    loaf: [558, 0, 53, 39, 26.5, 38.2],
    stand: [612, 0, 54, 47, 26.8, 47], // Zwischenbilder für flüssige Übergänge
    sitDown: [667, 0, 51, 47, 25.6, 47],
    lieDown: [719, 0, 54, 41, 26.9, 40.6],
    curl: [774, 0, 49, 33, 24.7, 32.4],
    side: [824, 0, 60, 32, 30.2, 31.3],
    stretchHalf: [885, 0, 53, 43, 26.7, 43.1],
    turn2: [939, 0, 55, 46, 27.7, 45.8], // Drehung von rechts nach links über den Betrachter
    turn3: [995, 0, 49, 47, 24.3, 46.4],
    turn4: [1045, 0, 40, 50, 19.9, 49.8],
    turn5: [1086, 0, 53, 49, 26.4, 48.5],
    turn6: [1140, 0, 55, 50, 27.7, 49.2],
    lickA: [1196, 0, 38, 53, 18.9, 52.6], // Putzen
    lickB: [1235, 0, 38, 53, 18.8, 52.6],
    washA: [1274, 0, 37, 51, 18.6, 50.2],
    washB: [1312, 0, 36, 50, 18, 50.1],
    lickBack: [1349, 0, 39, 52, 19.4, 51.9],
    stalk1: [1389, 0, 66, 30, 33.2, 29.6], // Jagd
    stalk2: [1456, 0, 67, 30, 33.3, 29.8],
    wiggle: [1524, 0, 56, 39, 28, 38.4],
    pounce: [1581, 0, 58, 48, 28.8, 47.9],
    mouse1: [1640, 0, 21, 10, 10.3, 9.7], // Maus
    mouse2: [1662, 0, 20, 11, 9.9, 10.8],
    mouseSit: [1683, 0, 15, 13, 7.7, 12.5],
    run1: [1699, 0, 65, 25, 30.2, 30.6], // Galopp (Anker an der Nase, Flugphasen schweben)
    run2: [1765, 0, 61, 30, 31, 29.3],
    run3: [1827, 0, 62, 30, 31.8, 29.3],
    run4: [1890, 0, 60, 25, 30.4, 31.9],
    run5: [1951, 0, 62, 32, 31.5, 31.9],
    run6: [2014, 0, 66, 30, 32.9, 32],
    roll1: [2081, 0, 61, 28, 30.3, 28.1], // auf dem Rücken wälzen
    roll2: [2143, 0, 60, 29, 30.1, 29],
    roll3: [2204, 0, 60, 33, 30.1, 32.3],
    roll4: [2265, 0, 60, 37, 30.2, 36.2],
    roll5: [2326, 0, 60, 30, 29.8, 29.9],
    roll6: [2387, 0, 62, 34, 30.9, 33.5],
    win2: [2450, 0, 36, 53, 17.8, 52.9], // aus dem Fenster schauen (von hinten)
    win3: [2487, 0, 30, 58, 15, 57.1],
    win4: [2518, 0, 31, 59, 15.3, 59],
    win5: [2550, 0, 31, 59, 15.6, 59],
    win6: [2582, 0, 41, 53, 20.3, 53],
    drink2: [2624, 0, 55, 45, 27.5, 44.7], // trinken
    drink3: [2680, 0, 52, 43, 25.8, 43],
    drink4: [2733, 0, 50, 43, 24.9, 42.6],
    drink5: [2784, 0, 53, 43, 26.4, 42.4],
    drink6: [2838, 0, 41, 49, 20.3, 49],
    sitIdle: [2880, 0, 38, 54, 19.1, 53.1],
    sitBlink: [2919, 0, 38, 54, 19, 53.3],
    sitLook: [2958, 0, 38, 54, 19.1, 53.1],
    sitTail: [2997, 0, 38, 54, 18.9, 53.1],
    loafDoze: [3036, 0, 51, 36, 25.7, 35.9],
    loafLook: [3088, 0, 51, 37, 25.7, 36.8],
    yawn: [3141, 0, 34, 53, 17, 53], // neu gegenüber der ersten Katze (art/cat/cat_moves.png)
    headTilt: [3176, 0, 41, 53, 17, 53],
    swipe: [3218, 0, 44, 53, 17, 53],
    scratch1: [3263, 0, 44, 61, 11.3, 61],
    scratch2: [3308, 0, 40, 57, 11.7, 57],
    sitEar: [3349, 0, 34, 54, 17, 54],
    frontSit: [3384, 0, 33, 54, 17.7, 54], // von vorne: die vierte Wand (art/cat/cat_front.png)
    meow: [3418, 0, 33, 49, 17.7, 49],
    paws: [3452, 0, 41, 62, 19.5, 62],
    scrL: [3494, 0, 36, 62, 19.7, 62],
    scrR: [3531, 0, 36, 62, 15.3, 62],
    boop: [3568, 0, 37, 57, 21.1, 57],
    fstand: [3606,  0,  33,  63,  15.9,  63], // auf den Betrachter zu (art/cat/cat_front_walk.png)
    fwalk1: [3640,  0,  32,  62,  15.4,  62],
    fwalk2: [3673,  0,  32,  59,  15.7,  59],
    fwalk3: [3706,  0,  32,  59,  15.9,  59],
    fwalk4: [3739,  0,  32,  57,  15.7,  57],
    fsitDown: [3772,  0,  32,  56,  15.6,  56],
    jumpAim: [3805,  0,  54,  40,  29,  40], // Sprung wie eine echte Katze (art/cat/cat_jump.png)
    jumpLaunch: [3860,  0,  55,  58,  17,  58],
    jumpRise: [3916,  0,  44,  64,  22,  64],
    jumpReach: [3961,  0,  64,  44,  32,  44],
    jumpLand: [4026,  0,  54,  39,  27.8,  39],
    jumpDown: [4081,  0,  54,  60,  27,  60],
  }
  const WALK = ['walk1', 'walk2', 'walk3', 'walk4']
  const TURN = ['stand', 'turn2', 'turn3', 'turn4', 'turn5', 'turn6']
  const RUN = ['run1', 'run2', 'run3', 'run4', 'run5', 'run6']

  // Posen-Graph: von einer Pose zur nächsten nur über benachbarte Bilder, z. B. stehen → halb sitzen → sitzen.
  const EDGES = [
    ['stand', 'sitDown'], ['sitDown', 'sit'], ['sit', 'lieDown'], ['lieDown', 'loaf'],
    ['loaf', 'curl'], ['curl', 'sleep'],
    ['loaf', 'roll1'], ['roll1', 'roll2'], ['roll2', 'roll3'], ['roll3', 'roll4'], ['roll3', 'roll5'], ['roll3', 'roll6'],
    ['sit', 'win2'], ['win2', 'win3'], ['win3', 'win4'], ['win3', 'win5'], ['win3', 'win6'],
    ['stand', 'drink2'], ['drink2', 'drink3'], ['drink3', 'drink4'], ['drink3', 'drink5'], ['drink6', 'sit'],
    ['stand', 'stretchHalf'], ['stretchHalf', 'stretch'], ['stand', 'crouch'], ['crouch', 'loaf'],
    ['stand', 'stalk1'], ['stalk1', 'wiggle'], ['wiggle', 'crouch'], ['pounce', 'crouch'],
    ['sit', 'yawn'], ['sit', 'headTilt'], ['sit', 'swipe'], ['sit', 'sitEar'], ['stand', 'scratch1'], ['scratch1', 'scratch2'],
    ['stand', 'turn2'], ['turn2', 'turn3'], ['turn3', 'turn4'], ['turn4', 'fstand'], // zum Betrachter drehen …
    ['fstand', 'fsitDown'], ['fsitDown', 'frontSit'], // … und sich hinsetzen
  ]
  const NEIGHBOURS = {}
  for (const [a, b] of EDGES) {
    ;(NEIGHBOURS[a] ??= []).push(b)
    ;(NEIGHBOURS[b] ??= []).push(a)
  }
  function path(from, to) {
    const prev = { [from]: null }
    const queue = [from]
    while (queue.length) {
      const node = queue.shift()
      if (node === to) break
      for (const n of NEIGHBOURS[node] ?? []) {
        if (n in prev) continue
        prev[n] = node
        queue.push(n)
      }
    }
    const steps = [to]
    while (prev[steps[0]] != null) steps.unshift(prev[steps[0]])
    return steps[0] === from ? steps : [from, to]
  }
  // Pose, in der eine Aktion beginnt (und endet, sofern POSE_OUT nichts anderes sagt).
  const POSE_IN = {
    walk: 'stand', exit: 'stand', turn: 'stand', jump: 'crouch', sit: 'sit', groom: 'sit',
    rest: 'loaf', roll: 'roll3', stretch: 'stretch', sleep: 'sleep', window: 'win3', drink: 'stand',
    watch: 'stand', stalk: 'stalk1', wiggle: 'wiggle', pounce: 'wiggle', miss: 'pounce',
    scratch: 'scratch1', yawn: 'sit', knock: 'sit', chase: 'stand', leapBall: 'wiggle', bat: 'sit',
    hopIn: 'crouch', bsleep: 'sleep', brest: 'loaf', hopOut: 'crouch', glass: 'frontSit', fstep: 'fstand', away: 'stand',
    offstage: 'stand', chaseIn: 'stand', runIn: 'stand', holeWatch: 'crouch',
  }
  const POSE_OUT = { pounce: 'pounce', drink: 'sit', leapBall: 'pounce', hopIn: 'loaf' }

  // Eine Aktion liefert Ebenen: Bild + Deckkraft, Drehung (um die Bildmitte), Stauchung, Versatz.
  // f = Blickrichtung, in der die Ebene entstand – beim Überblenden nach einer Drehung bleibt das alte Bild richtig herum.
  const layer = (frame, o = {}) => ({ frame, alpha: 1, rot: 0, sx: 1, sy: 1, dx: 0, oy: 0, f: cat.facing, ...o })
  const lerp = (a, b, k) => a + (b - a) * k

  // Überblenden von a nach b (k = 0 → a, 1 → b). Bei je einem Bild gleichen sich dabei auch Größe, Drehung
  // und Lage an, sodass die Umrisse ineinander übergehen statt doppelt zu erscheinen. b wird zuerst und schnell
  // deckend gezeichnet, a darüber ausgeblendet – so scheint nie der Hintergrund durch die Katze.
  function blend(a, b, k) {
    if (a.length === 1 && b.length === 1) {
      const [la, lb] = [a[0], b[0]]
      const [, , wa, ha] = FRAMES[la.frame]
      const [, , wb, hb] = FRAMES[lb.frame]
      const w = lerp(wa * la.sx, wb * lb.sx, k)
      const h = lerp(ha * la.sy, hb * lb.sy, k)
      const shared = { rot: lerp(la.rot, lb.rot, k), dx: lerp(la.dx, lb.dx, k), oy: lerp(la.oy, lb.oy, k) }
      return [
        { ...lb, ...shared, sx: w / wb, sy: h / hb, alpha: lb.alpha * Math.min(1, k * 2) },
        { ...la, ...shared, sx: w / wa, sy: h / ha, alpha: la.alpha * (1 - k) },
      ]
    }
    return [
      ...b.map((l) => ({ ...l, alpha: l.alpha * Math.min(1, k * 2) })),
      ...a.map((l) => ({ ...l, alpha: l.alpha * (1 - k) })),
    ]
  }
  // Bilderfolge abspielen: steps[i] wird über ease(k) in steps[i + 1] übergeblendet, k läuft von 0 bis steps.length - 1.
  // Jedes Bild steht den Großteil seiner Zeit voll da, gewechselt wird in einem kurzen Fenster (wie bei einem
  // Trickfilm) – lange Überblendungen sähen aus wie zwei durchscheinende Katzen übereinander.
  function sequence(steps, k, o = {}) {
    const i = Math.min(Math.floor(k), steps.length - 2)
    const w = clamp((Math.min(1, k - i) - 0.38) / 0.24, 0, 1)
    return blend([layer(steps[i], o)], [layer(steps[i + 1], o)], ease(w))
  }

  function drawSprite(frame, x, y, f, o = {}) {
    const { alpha = 1, rot = 0, sx = 1, sy = 1 } = o
    if (alpha <= 0.01) return
    const [fx, fy, fw, fh, ax, ay] = FRAMES[frame]
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.translate(x, y)
    ctx.scale(f * sx, sy)
    if (rot) {
      ctx.translate(0, -fh / 2)
      ctx.rotate(rot)
      ctx.translate(0, fh / 2)
    }
    ctx.drawImage(sprites, fx, fy, fw, fh, -ax, -ay, fw, fh)
    ctx.restore()
  }
  const drawLayer = (l) =>
    drawSprite(l.frame, cat.x + l.dx * l.f * cat.scale, cat.y + l.oy + cat.dz, l.f, { ...l, sx: l.sx * cat.scale, sy: l.sy * cat.scale })

  // ---- Maus: kommt aus dem Loch, setzt sich, flitzt beim Angriff zurück (und guckt manchmal noch frech heraus).
  const mouse = { state: 'gone', x: 0, dir: -1, target: 0, phase: 0, t: 0, cheeky: false }

  function updateMouse(dt) {
    const m = mouse
    m.t += dt
    if (m.state === 'out') {
      m.x += m.dir * 0.07 * dt
      m.phase += (0.07 * dt) / 3
      if ((m.dir < 0 && m.x <= m.target) || (m.dir > 0 && m.x >= m.target)) Object.assign(m, { state: 'sit', t: 0 })
    } else if (m.state === 'flee') {
      m.dir = 1
      m.x += 0.22 * dt
      m.phase += (0.22 * dt) / 3
      if (m.x >= HOLE_X) Object.assign(m, m.cheeky ? { state: 'peek', t: 0, x: HOLE_X - 4 } : { state: 'gone' })
    } else if (m.state === 'runIn') {
      m.dir = 1
      m.x += 0.16 * dt
      m.phase += (0.16 * dt) / 3
      if (m.x >= HOLE_X) m.state = 'gone'
    } else if (m.state === 'peek' && m.t > 900) m.state = 'gone'
  }

  function drawMouse() {
    const m = mouse
    if (m.state === 'gone') return
    const y = FLOORS[1]
    if (m.state === 'sit') drawSprite('mouseSit', m.x, y - Math.max(0, Math.sin(m.t / 140)) * 0.8, -1) // schnuppert
    else if (m.state === 'peek') drawSprite('mouseSit', m.x, y, -1)
    else drawSprite(Math.floor(m.phase) % 2 ? 'mouse2' : 'mouse1', m.x, y, m.dir)
  }

  // Wasserschüssel – im Vordergrund, damit sie vor dem Maul der trinkenden Katze steht.
  function drawBowl() {
    const x = BOWL_X
    const y = FLOORS[1]
    ctx.fillStyle = '#ef4444'
    ctx.beginPath()
    ctx.moveTo(x - 12, y - 7)
    ctx.lineTo(x + 12, y - 7)
    ctx.lineTo(x + 9, y)
    ctx.lineTo(x - 9, y)
    ctx.fill()
    ctx.fillStyle = '#38bdf8' // Wasser
    ctx.beginPath()
    ctx.ellipse(x, y - 7, 11, 2, 0, 0, TAU)
    ctx.fill()
    if (bowlRipple) {
      ctx.strokeStyle = 'rgba(224, 242, 254, 0.8)'
      ctx.lineWidth = 0.8
      ctx.beginPath()
      ctx.ellipse(x - 2, y - 7, 3 + ((now / 60) % 6), 0.8 + ((now / 60) % 6) * 0.15, 0, 0, TAU)
      ctx.stroke()
    }
    ctx.fillStyle = '#fca5a5'
    ctx.fillRect(x - 12, y - 7.5, 24, 1.2)
  }

  // ---- Tageszeit (echte Uhrzeit in Wien): Himmel im Fenster, Licht im Zimmer, Stehlampe, müde Katze in der Nacht
  const env = { at: -1, sun: { alt: 30, az: 180 }, moon: { alt: -10, az: 0, phase: 0 }, dark: 0, warm: 0, hour: 12, night: false, lamp: false }
  function updateEnv() {
    if (env.at >= 0 && now - env.at < (demo ? 400 : 10000)) return
    env.at = now
    const d = date()
    env.sun = sunPosition(d)
    env.moon = moonPosition(d)
    const alt = env.sun.alt
    env.hour = d.getHours() + d.getMinutes() / 60
    env.dark = clamp((2 - alt) / 10, 0, 1) // 0 bei Tag, 1 ab 8° unter dem Horizont
    env.warm = clamp(1 - Math.abs(alt - 2) / 6, 0, 1) // Abend- und Morgenrot
    env.night = env.hour >= 23.5 || env.hour < 6.5 // Schlafenszeit: Licht aus, die Katze ist ruhiger
    env.lamp = alt < 3 && ((env.hour >= 14 && env.hour < 23.5) || (env.hour >= 6 && env.hour < 9))
    skyAt = -1e9
  }

  // Himmel im Fenster: Farbe nach Sonnenhöhe, Sonne, Mond, Sterne, Wolken, ab und zu ein Vogel, unten Nachbardächer.
  const skyCanvas = createCanvas(pane.w, pane.h)
  const skg = skyCanvas.getContext('2d')
  let skyAt = -1e9
  const skyStars = Array.from({ length: 16 }, () => [rand(0, pane.w), rand(0, pane.h * 0.62), rand(0, TAU)])
  const clouds = Array.from({ length: 3 }, () => ({ x: rand(-10, pane.w), y: rand(3, pane.h * 0.42), s: rand(0.6, 1), v: rand(0.0008, 0.0016) }))
  let bird = null
  let nextBird = rand(15000, 45000)
  // Dächer der Nachbarhäuser als Umriss [x, y] in Anteilen des Fensters (mit Kirchturmspitze), dazu ein paar Fenster
  const ROOFS = [[0, 0.8], [0.1, 0.72], [0.22, 0.72], [0.22, 0.8], [0.38, 0.8], [0.44, 0.6], [0.5, 0.45], [0.56, 0.6], [0.6, 0.76], [0.72, 0.76], [0.8, 0.68], [0.92, 0.68], [1, 0.74], [1, 1], [0, 1]]
  const LIT = [[0.08, 0.84], [0.16, 0.86], [0.3, 0.88], [0.5, 0.7], [0.66, 0.84], [0.84, 0.78], [0.92, 0.88]]
  function drawSky(dt) {
    for (const c of clouds) {
      c.x += c.v * dt
      if (c.x > pane.w + 14) Object.assign(c, { x: -14, y: rand(3, pane.h * 0.42) })
    }
    if (bird) {
      bird.x += bird.v * dt
      if (bird.x < -6 || bird.x > pane.w + 6) bird = null
    } else if (now >= nextBird) {
      nextBird = now + rand(25000, 70000)
      if (env.dark < 0.3) {
        const v = Math.random() < 0.5 ? 0.012 : -0.012
        bird = { x: v > 0 ? -5 : pane.w + 5, y: rand(5, pane.h * 0.45), v }
      }
    }
    // Neu malen höchstens 5× pro Sekunde (spart Tastenbilder), mit Vogel bei jedem Bild
    if (bird || now - skyAt >= 200) {
      skyAt = now
      const g = skg
      const { sun, moon, dark } = env
      const [top, bottom] = skyColors(sun.alt)
      g.globalCompositeOperation = 'source-over'
      const grad = g.createLinearGradient(0, 0, 0, pane.h)
      grad.addColorStop(0, rgb(top))
      grad.addColorStop(1, rgb(bottom))
      g.fillStyle = grad
      g.fillRect(0, 0, pane.w, pane.h)
      if (dark > 0.3) {
        for (const [x, y, p] of skyStars) {
          g.fillStyle = `rgba(255,255,240,${(dark - 0.3) * (0.6 + 0.4 * Math.sin(now / 600 + p))})`
          g.fillRect(x, y, 1, 1)
        }
      }
      // Himmelsrichtung über die Fensterbreite (Süden in der Mitte), Höhe nach oben
      const azX = (az) => ((az - 100) / 160) * pane.w
      const altY = (alt) => pane.h * 0.62 - (alt / 30) * pane.h * 0.55
      if (moon.alt > -3) {
        const x = azX(moon.az)
        const y = altY(moon.alt)
        const lit = (1 - Math.cos(moon.phase * TAU)) / 2
        if (lit > 0.05) {
          g.fillStyle = `rgba(254,249,195,${0.35 + 0.65 * dark})`
          g.beginPath()
          g.arc(x, y, 3.5, 0, TAU)
          g.fill()
          if (lit < 0.95) {
            // Schatten: Scheibe in Himmelsfarbe, je nach Phase seitlich versetzt
            g.fillStyle = rgb(mix(top, bottom, clamp(y / pane.h, 0, 1)))
            g.beginPath()
            g.arc(x + (moon.phase < 0.5 ? -1 : 1) * 7 * lit, y, 3.6, 0, TAU)
            g.fill()
          }
        }
      }
      if (sun.alt > -3) {
        const x = azX(sun.az)
        const y = altY(sun.alt)
        const core = mix([255, 240, 160], [255, 150, 70], clamp(1 - sun.alt / 12, 0, 1))
        const glow = g.createRadialGradient(x, y, 1, x, y, 11)
        glow.addColorStop(0, rgb(core, 0.7))
        glow.addColorStop(1, rgb(core, 0))
        g.fillStyle = glow
        g.fillRect(x - 11, y - 11, 22, 22)
        g.fillStyle = rgb(core)
        g.beginPath()
        g.arc(x, y, 3.5, 0, TAU)
        g.fill()
      }
      g.fillStyle = rgb(mix(mix([255, 255, 255], [255, 200, 170], env.warm), [70, 78, 110], dark), 0.85)
      for (const c of clouds) {
        g.beginPath()
        for (const [dx, dy, r] of [[0, 0, 3.5], [4, -2, 4.5], [9, 0, 3.5], [4, 1.5, 3.5]]) {
          g.moveTo(c.x + dx * c.s + r * c.s, c.y + dy * c.s)
          g.arc(c.x + dx * c.s, c.y + dy * c.s, r * c.s, 0, TAU)
        }
        g.fill()
      }
      if (bird) {
        const flap = Math.sin(now / 90) * 1.3
        g.strokeStyle = '#334155'
        g.lineWidth = 0.9
        g.beginPath()
        g.moveTo(bird.x - 2.5, bird.y - flap)
        g.lineTo(bird.x, bird.y)
        g.lineTo(bird.x + 2.5, bird.y - flap)
        g.stroke()
      }
      g.fillStyle = rgb(mix(mix([92, 104, 134], [150, 110, 110], env.warm * 0.5), [20, 24, 46], dark))
      g.beginPath()
      for (const [x, y] of ROOFS) g.lineTo(x * pane.w, y * pane.h)
      g.fill()
      if (dark > 0.4) {
        g.fillStyle = `rgba(255,214,120,${dark})`
        for (const [x, y] of LIT) g.fillRect(x * pane.w, y * pane.h, 1.6, 1.6)
      }
      g.globalCompositeOperation = 'destination-in'
      g.drawImage(pane.mask, 0, 0)
      g.globalCompositeOperation = 'source-over'
    }
    ctx.drawImage(skyCanvas, pane.x, pane.y)
  }

  // Licht im Zimmer: nachts dunkel, abends leuchtet die Stehlampe einen warmen Kreis aus. Das Fensterglas bleibt
  // hell (der Himmel hat schon seine Nachtfarben); die Katze wird für sich abgedunkelt – sitzt sie vor dem Fenster,
  // soll kein Fensterkreuz auf ihrem Fell erscheinen.
  const shadeAll = createCanvas(width, height) // Abdunkelung mit Lichtkreis der Lampe
  const shadeRoom = createCanvas(width, height) // dieselbe, ohne das Fensterglas
  const front = createCanvas(width, height) // Katze, Korb-Vorderwand und Schüssel, getrennt abgedunkelt
  let lampGlow = 0
  function makeShade(dt) {
    lampGlow = clamp(lampGlow + ((env.lamp ? 1 : -1) * dt) / 1200, 0, 1)
    if (env.dark <= 0.01) return false
    const g = shadeAll.getContext('2d')
    g.globalCompositeOperation = 'source-over'
    g.clearRect(0, 0, width, height)
    g.fillStyle = `rgba(8,12,34,${0.6 * env.dark})`
    g.fillRect(0, 0, width, height)
    if (lampGlow > 0) {
      g.globalCompositeOperation = 'destination-out'
      const r = g.createRadialGradient(LAMP.x, LAMP.y + 12, 4, LAMP.x, LAMP.y + 12, 150)
      r.addColorStop(0, `rgba(0,0,0,${0.92 * lampGlow})`)
      r.addColorStop(0.45, `rgba(0,0,0,${0.6 * lampGlow})`)
      r.addColorStop(1, 'rgba(0,0,0,0)')
      g.fillStyle = r
      g.fillRect(0, 0, width, height)
    }
    const h = shadeRoom.getContext('2d')
    h.globalCompositeOperation = 'source-over'
    h.clearRect(0, 0, width, height)
    h.drawImage(shadeAll, 0, 0)
    h.globalCompositeOperation = 'destination-out'
    h.drawImage(pane.mask, pane.x, pane.y)
    return true
  }
  // Warmes Licht obendrauf: Schein um den Lampenschirm, Abend- und Morgenrot
  function drawGlow() {
    const { dark, warm } = env
    if (warm > 0 && dark < 0.7) {
      ctx.fillStyle = `rgba(255,150,80,${0.1 * warm})`
      ctx.fillRect(0, 0, width, height)
    }
    if (lampGlow > 0 && dark > 0.01) {
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      const w = ctx.createRadialGradient(LAMP.x, LAMP.y, 2, LAMP.x, LAMP.y, 60)
      w.addColorStop(0, `rgba(255,190,110,${0.4 * lampGlow * dark})`)
      w.addColorStop(1, 'rgba(255,190,110,0)')
      ctx.fillStyle = w
      ctx.fillRect(LAMP.x - 60, LAMP.y - 60, 120, 120)
      ctx.restore()
    }
  }

  // ---- Tasse auf dem Regal: die Katze schubst sie gern hinunter; nach ein paar Minuten steht sie wieder oben.
  const MUG_Y = FLOORS[0] - 5.5
  const mug = { state: 'shelf', x: MUG_HOME, y: MUG_Y, vx: 0, vy: 0, spin: 0, rot: 0, alpha: 1, t: 0, wob: -1e9 }
  function updateMug(dt) {
    const m = mug
    m.t += dt
    if (m.state === 'fall') {
      m.vy += 0.0006 * dt
      m.x += m.vx * dt
      m.y += m.vy * dt
      m.rot += m.spin * dt
      const floorY = FLOORS[1] - 5
      if (m.y >= floorY) {
        m.y = floorY
        if (m.vy > 0.12) {
          m.vy = -m.vy * 0.3 // ein kleiner Hopser auf dem Teppich
          m.spin *= 0.5
        } else {
          const q = Math.PI / 2
          Object.assign(m, { state: 'floor', vy: 0, t: 0, back: demo ? rand(15000, 30000) : rand(90000, 240000), rot: Math.round(m.rot / q) * q })
        }
      }
    } else if (m.state === 'floor') {
      if (m.t > m.back && !(cat.row === 0 && Math.abs(cat.x - MUG_HOME) < 60)) m.state = 'tidy'
    } else if (m.state === 'tidy') {
      // aufgeräumt: unten verblassen, oben wieder erscheinen
      m.alpha -= dt / 1500
      if (m.alpha <= 0) Object.assign(m, { state: 'shelf', x: MUG_HOME, y: MUG_Y, rot: 0, alpha: 0 })
    } else if (m.alpha < 1) m.alpha = Math.min(1, m.alpha + dt / 1500)
  }
  function drawMug() {
    const w = now - mug.wob
    const wobble = w < 450 ? Math.sin(w / 45) * 0.25 * (1 - w / 450) : 0 // wackelt nach einem Tatzenhieb
    drawProp('mug', mug.x, mug.y, { rot: mug.rot + wobble, alpha: mug.alpha })
  }

  // ---- Tastenlücken: wo die Katze (Mitte x) gut sichtbar auf einer Taste steht, m = Mindestabstand zur Lücke
  const PITCH = KEY_SIZE + GAP
  const HUNT_GAP = 64 // so weit vor der Maus bleibt sie lauernd stehen, bevor sie springt
  const onKey = (x, m = 10) => {
    const k = ((x % PITCH) + PITCH) % PITCH
    return k >= m && k <= KEY_SIZE - m
  }
  // Abstand zu einem Ziel bei base (Katze auf der Seite -dir): möglichst nahe an dist, in [lo, hi], mit der Katze auf
  // einer Taste; geht es so nicht, der nächste passende bis max (sonst bleibt es bei dist).
  function keyDist(base, dir, dist, lo, hi, max = hi, m = 10) {
    for (let d = 0; d <= Math.max(dist - lo, max - dist); d++) {
      for (const v of [dist + d, dist - d]) if (v >= lo && v <= (d <= hi - dist ? hi : max) && onKey(base - dir * v, m)) return v
    }
    return dist
  }

  // ---- Wollknäuel auf dem Boden: rollt nach jedem Tatzenhieb und bremst langsam ab.
  const ball = { x: 160, vx: 0, rot: 0 }
  const inGap = (x) => {
    const k = x % (KEY_SIZE + GAP)
    return k > KEY_SIZE - 3 || k < 3
  }
  function updateBall(dt) {
    ball.x += ball.vx * dt
    ball.rot += (ball.vx * dt) / 5
    ball.vx *= Math.pow(0.9975, dt)
    if (ball.x < 10) {
      ball.x = 10
      ball.vx = Math.abs(ball.vx) * 0.6
    }
    if (ball.x > HOLE_X - 14) {
      ball.x = HOLE_X - 14
      ball.vx = -Math.abs(ball.vx) * 0.6
    }
    // nicht im Zwischenraum zweier Tasten liegen bleiben
    if (Math.abs(ball.vx) < 0.004 && inGap(ball.x)) ball.vx = (ball.x % (KEY_SIZE + GAP) > 48 ? 1 : -1) * 0.006
    else if (Math.abs(ball.vx) < 0.0005) ball.vx = 0
  }
  const drawBall = () => drawProp('yarn', ball.x, FLOORS[1] - 4, { rot: ball.rot, ax: 5, ay: 5 })

  // ---- Schnurren: kleine Herzen steigen auf (im Körbchen)
  const hearts = []
  function purr(a, e, dy) {
    if (e >= (a.nextHeart ??= rand(1500, 4000))) {
      a.nextHeart = e + rand(3000, 7000)
      hearts.push({ x: cat.x + cat.facing * 10, y: cat.y + dy, age: 0 })
    }
  }
  function drawHearts(dt) {
    ctx.fillStyle = '#fb7185'
    for (let i = hearts.length - 1; i >= 0; i--) {
      const h = hearts[i]
      h.age += dt
      const k = h.age / 2400
      if (k >= 1 || leaving) {
        hearts.splice(i, 1)
        continue
      }
      const x = h.x + Math.sin(h.age / 350) * 2
      const y = h.y - k * 22
      const s = 2 + k * 1.5
      ctx.globalAlpha = 1 - k
      ctx.beginPath()
      ctx.moveTo(x, y + s * 0.9)
      ctx.bezierCurveTo(x - s * 1.4, y - s * 0.1, x - s * 0.6, y - s * 1.1, x, y - s * 0.35)
      ctx.bezierCurveTo(x + s * 0.6, y - s * 1.1, x + s * 1.4, y - s * 0.1, x, y + s * 0.9)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  // ---- Verhalten
  // scale/dz: Tiefe – näher am Betrachter ist sie größer und steht etwas tiefer im Bild (vierte Wand)
  const cat = { x: 0, y: 0, row: 1, dir: 1, facing: 1, pose: 'stand', inBasket: false, scale: 1, dz: 0 }
  let act = null // laufende Aktion
  let queue = [] // geplante Aktionen danach; Übergänge und Umdrehen werden beim Start davor eingeschoben
  let from = [] // Ebenen, aus denen in die laufende Aktion übergeblendet wird
  let shown = [] // zuletzt gezeichnete Ebenen
  let now = 0
  let bowlRipple = false // Katze schlabbert gerade: Wasser kräuselt sich
  let leaving = false // Taste gedrückt: Katze läuft aus dem Bild, Hintergrund ist weg
  let gone = false
  let wasLocked = false
  let shiftAt = null // gesperrt: wann sie das nächste Mal den Schlafplatz wechselt
  let shift = null // Platzwechsel läuft: 'wake' (aufstehen) → 'move' (hingehen) → wieder schlafen
  const zs = [] // aufsteigende „z“ beim Schlafen

  // Zeiger der Wanduhr nach der echten Uhrzeit (Stunden- und Minutenzeiger gleiten, Sekundenzeiger springt).
  function drawClock() {
    const d = date()
    const sec = d.getSeconds()
    const min = d.getMinutes() + sec / 60
    const hour = (d.getHours() % 12) + min / 60
    const hand = (turns, len, w, color) => {
      const a = turns * TAU - Math.PI / 2
      ctx.strokeStyle = color
      ctx.lineWidth = w
      ctx.beginPath()
      ctx.moveTo(CLOCK_X - Math.cos(a) * len * 0.18, CLOCK_Y - Math.sin(a) * len * 0.18)
      ctx.lineTo(CLOCK_X + Math.cos(a) * len, CLOCK_Y + Math.sin(a) * len)
      ctx.stroke()
    }
    ctx.save()
    ctx.lineCap = 'round'
    hand(hour / 12, 9, 2.6, '#3b2412')
    hand(min / 60, 14, 1.8, '#3b2412')
    hand(sec / 60, 15, 1, '#dc2626')
    ctx.fillStyle = '#3b2412'
    ctx.beginPath()
    ctx.arc(CLOCK_X, CLOCK_Y, 1.6, 0, TAU)
    ctx.fill()
    ctx.restore()
  }

  // ---- Sternschnuppe im Fenster: ab und zu ein heller Kopf mit Schweif, schräg nach unten.
  const starLayer = createCanvas(pane.w, pane.h)
  const sg = starLayer.getContext('2d')
  let star = null
  let nextStar = rand(8000, 20000)
  function drawStar(dt) {
    if (!star && act?.name === 'window' && !act.starSeen && nextStar - now > 10000) {
      act.starSeen = true // schaut sie hinaus, kommt bald eine (sonst sieht man sie selten zusammen)
      nextStar = now + rand(2500, 9000)
    }
    if (!star && now >= nextStar && env.dark < 0.6) nextStar = now + rand(20000, 40000) // nur bei Nacht
    if (!star && now >= nextStar) {
      const dir = Math.random() < 0.5 ? 1 : -1
      const angle = rand(0.35, 0.65)
      star = {
        age: 0, dur: rand(600, 900), dir, len: rand(12, 18), travel: rand(30, 42),
        x: dir > 0 ? rand(0.05, 0.45) * pane.w : rand(0.55, 0.95) * pane.w, y: rand(0.05, 0.2) * pane.h,
        vx: Math.cos(angle) * dir, vy: Math.sin(angle),
      }
    }
    if (!star) return
    star.age += dt
    const k = star.age / star.dur
    if (k >= 1) {
      star = null
      nextStar = now + rand(30000, 75000)
      return
    }
    const hx = star.x + star.vx * star.travel * k
    const hy = star.y + star.vy * star.travel * k
    const tail = star.len * Math.min(1, k * 3) // Schweif wächst erst
    const tx = hx - star.vx * tail
    const ty = hy - star.vy * tail
    sg.clearRect(0, 0, pane.w, pane.h)
    sg.globalAlpha = Math.sin(Math.PI * k) ** 0.5 // ein- und ausblenden
    const grad = sg.createLinearGradient(tx, ty, hx, hy)
    grad.addColorStop(0, 'rgba(255,255,255,0)')
    grad.addColorStop(1, 'rgba(255,250,220,1)')
    sg.strokeStyle = grad
    sg.lineWidth = 1.5
    sg.lineCap = 'round'
    sg.beginPath()
    sg.moveTo(tx, ty)
    sg.lineTo(hx, hy)
    sg.stroke()
    sg.fillStyle = '#fffbe6'
    sg.beginPath()
    sg.arc(hx, hy, 1.3, 0, TAU)
    sg.fill()
    sg.globalAlpha = 1
    sg.globalCompositeOperation = 'destination-in'
    sg.drawImage(pane.mask, 0, 0)
    sg.globalCompositeOperation = 'source-over'
    ctx.drawImage(starLayer, pane.x, pane.y) // vor dem Zimmer gemalt: der Fensterrahmen liegt darüber
  }

  const stepMs = () => (leaving ? 110 : 210) // Dauer je Zwischenbild

  function plan(...items) {
    queue = items.filter(Boolean)
    if (!queue.length) queue = [['sit', { dur: 1500 }]]
    advance()
  }

  // Nächste Aktion starten. Passt die Pose oder Blickrichtung nicht, werden erst Zwischenbilder
  // (über den Posen-Graphen) und gegebenenfalls eine Drehung eingeschoben.
  function advance() {
    const [name, opts] = queue[0]
    if (opts?.dir) cat.dir = typeof opts.dir === 'function' ? opts.dir() : opts.dir // z. B. zur Schüssel hin schauen
    if (name !== 'trans' && name !== 'turn') {
      const pre = []
      let pose = cat.pose
      const via = (to) => {
        const steps = path(pose, to)
        if (steps.length > 1) pre.push(['trans', { steps, dur: (steps.length - 1) * stepMs() }])
        pose = to
      }
      if (cat.dir !== cat.facing) {
        via('stand')
        pre.push(['turn', { dur: 1050 }])
      }
      via(POSE_IN[name])
      queue.unshift(...pre)
    }
    const [next, extra] = queue.shift()
    from = shown
    act = { name: next, t0: now, ...extra }
  }

  function finish() {
    if (act.name === 'turn') cat.facing = cat.dir
    cat.pose = act.name === 'trans' ? act.steps.at(-1) : (POSE_OUT[act.name] ?? POSE_IN[act.name])
    if (act.name === 'exit') {
      gone = true
      exitSide = cat.x < width / 2 ? -1 : 1
      reenterAt = now + rand(800, 2500) // Mitbewohner: kurz draußen, dann wieder herein
      enterDelay = rand(2500, 5000) // … aber erst ein paar Sekunden, nachdem wieder eine Taste frei ist
    } else if (queue.length) advance()
    else if (leaving) leaveStep()
    else nextAction()
  }

  // Abgang aus der Wohnung (Taste gedrückt): Ist in ihrer Reihe eine Taste frei, geht sie dorthin und bleibt als
  // Mitbewohner; sonst läuft sie hinaus (und kommt als Mitbewohner auf derselben Seite wieder herein).
  function leaveStep() {
    if (leaveTarget && cat.row === leaveTarget.row && Math.abs(cat.x - leaveTarget.x) < 2) {
      leaving = false
      leaveTarget = null
      handedOver = true
      companion = { free: freeKeys }
      return plan(['sit', { dur: rand(1500, 3000) }])
    }
    const spots = freeKeys ? freeSpots(cat.row) : []
    if (!spots.length) {
      leaveTarget = null
      return startExit()
    }
    leaveTarget = spots.sort((a, b) => Math.abs(a.x - cat.x) - Math.abs(b.x - cat.x))[0]
    if (Math.abs(leaveTarget.x - cat.x) < 2) return leaveStep()
    const dir = leaveTarget.x >= cat.x ? 1 : -1
    plan(['walk', { tx: leaveTarget.x, dir, speed: 0.06, phase: 0 }]) // zügig, aber ohne Hast
  }

  // Hingehen als Plan-Eintrag (die Richtung ergibt sich aus der Position beim Start).
  function walkItem(tx, from = cat.x) {
    if (Math.abs(tx - from) < 2) return null // schon da
    const run = Math.random() < 0.2
    return ['walk', { tx, dir: tx >= from ? 1 : -1, speed: run ? 0.075 : rand(0.028, 0.04), phase: Math.floor(rand(0, 4)) }]
  }
  const walkTo = (tx) => plan(walkItem(tx))
  // Ablauf aus [Bild, Millisekunden] als Aktion (Putzen, Wälzen, Fenster, Trinken).
  const scripted = (name, script) => [name, { script, dur: script.reduce((sum, [, ms]) => sum + ms, 0) }]

  // In Blickrichtung aus dem Bild rennen (kein Umdrehen, das kostet nur Zeit).
  function startExit() {
    cat.dir = cat.facing
    plan(['exit', { phase: 0 }])
  }

  // Putzen als Ablauf aus Bildern und Haltezeiten: Pfote lecken, Gesicht waschen, Rücken lecken.
  function groomScript() {
    const script = [['sit', 250]]
    const lick = (n) => {
      for (let i = 0; i < n; i++) script.push(['lickA', 230], ['lickB', 210])
    }
    lick(times(3 + Math.floor(rand(0, 3))))
    for (let round = 0, rounds = times(1); round < rounds; round++) {
      if (Math.random() < 0.65) {
        for (let i = 0, n = 2 + Math.floor(rand(0, 2)); i < n; i++) script.push(['washA', 330], ['washB', 330])
        lick(2)
      }
      if (round < rounds - 1) script.push(['sit', rand(400, 1200)]) // kurze Pause, dann weiter putzen
    }
    if (Math.random() < 0.4) script.push(['sit', 250], ['lickBack', 1600])
    script.push(['sit', 300])
    return script
  }

  // Auf dem Rücken: Pfoten in die Luft, Tatzen schlagen, sich hin und her wälzen.
  function rollScript() {
    const script = [['roll3', 400]]
    for (let i = 0, n = times(5 + Math.floor(rand(0, 4)), mild()); i < n; i++) {
      script.push(pick([['roll4', 380], ['roll5', 480], ['roll6', 480]]), ['roll3', rand(250, 450)])
    }
    return script
  }

  // Am Fenster: hinausschauen, mal links, mal rechts einem Vogel nachsehen, mit dem Schwanz schlagen.
  function windowScript() {
    const script = [['win3', 1500]]
    for (let i = 0, n = times(3 + Math.floor(rand(0, 3))); i < n; i++) {
      script.push(pick([['win4', rand(1000, 2200)], ['win5', rand(1000, 2200)], ['win6', 700]]), ['win3', rand(700, 1500)])
    }
    return script
  }

  // An der Schüssel: Kopf senken, schlabbern, kurz Maul lecken, hinsetzen und zufrieden die Lippen lecken.
  function drinkScript() {
    const script = [['drink2', 350]]
    for (let i = 0, n = times(6 + Math.floor(rand(0, 6)), mild()); i < n; i++) script.push(['drink3', 190], ['drink4', 190])
    script.push(['drink5', 700], ['drink3', 300])
    for (let i = 0; i < 3; i++) script.push(['drink4', 190], ['drink3', 190])
    script.push(['drink2', 300], ['drink6', 1200])
    return script
  }

  // Kratzbaum: auf den Hinterbeinen, die Krallen ziehen am Sisal herunter.
  function scratchScript() {
    const script = [['scratch1', 350]]
    for (let i = 0, n = times(4 + Math.floor(rand(0, 4)), mild()); i < n; i++) script.push(['scratch2', 230], ['scratch1', 260])
    return script
  }
  const yawnItem = () => scripted('yawn', [['sitIdle', 400], ['yawn', 1700], ['sitIdle', 600]])

  // Gemütlichkeit (config.json screensaver.catCalm): Dauern der Ruhezustände in ms, Faktor für Wiederholungen
  // in Abläufen (Putzen, Fenster …) und wie lange sie nach dem Hinsetzen bevorzugt in der Nähe bleibt.
  const CALM = {
    1: { rep: 1, sit: [2500, 5000], rest: [3000, 6000], sleep: [6000, 10000], settle: [0, 0] },
    2: { rep: 1.8, sit: [8000, 15000], rest: [10000, 25000], sleep: [25000, 60000], settle: [25000, 45000] },
    3: { rep: 2.6, sit: [15000, 30000], rest: [20000, 45000], sleep: [45000, 90000], settle: [50000, 80000] },
  }
  const calm = () => (demo ? CALM[1] : (CALM[catCalm()] ?? CALM[2])) // Vorführung: kurze Ruhezeiten
  const times = (n, f = calm().rep) => Math.max(1, Math.round(n * f)) // Wiederholungen je nach Gemütlichkeit
  const mild = () => 1 + (calm().rep - 1) * 0.6 // schwächer gestreckt: Trinken, Wälzen
  const RESTING = ['sit', 'groom', 'rest', 'sleep', 'roll', 'window', 'drink', 'yawn', 'basket', 'bsleep', 'brest']
  let settledUntil = 0 // bis dahin: Ruhekette (sitzen → putzen → hinlegen → schlafen …) statt herumlaufen

  // Bildschirm gesperrt: unten ins Körbchen, oben auf dem Regal einrollen.
  function goToSleep() {
    return cat.row === 1 && !companion ? start('basket', 'bsleep') : start('sleep')
  }

  // Platzwechsel im Schlaf: woanders hingehen oder in die andere Reihe springen; danach legt sie sich wieder hin
  // (unten in der Wohnung ins Körbchen). Ist als Mitbewohner keine andere Taste frei, dreht sie sich nur um.
  function moveToSleep() {
    if (companion) {
      const here = keyAt(cat.x, cat.row)
      const spots = freeSpots().filter((sp) => keyAt(sp.x, sp.row) !== here)
      if (!spots.length) return plan(['stretch', { dur: 1800, dir: -cat.facing }])
      const spot = pick(spots)
      return spot.row === cat.row ? walkTo(spot.x) : jumpTo(spot)
    }
    // unten liegt sie im Körbchen: hinauf aufs Regal; oben: auf dem Regal weiter oder hinunter ins Körbchen
    return cat.row === 1 || Math.random() < 0.5 ? start('jump') : start('walk')
  }

  function nextAction() {
    const prev = act?.name
    // Mitbewohner auf einer Taste, die nicht (mehr) frei ist: gleich los (aufwachen ohne Strecken und Gähnen)
    if (companion && !gone && !freeHere()) return relocate()
    if (asleep() && !leaving) {
      if (shift === 'wake') {
        shift = 'move'
        return prev === 'bsleep' ? plan(['hopOut', { dur: 700 }], ['stretch', { dur: 2600 }], yawnItem()) : plan(['stretch', { dur: 2600 }], yawnItem())
      }
      if (shift === 'move') {
        shift = null
        return moveToSleep()
      }
      return goToSleep()
    }
    if (prev === 'sleep') return plan(['stretch', { dur: 2600 }], yawnItem()) // nach dem Aufwachen strecken und gähnen
    if (prev === 'bsleep' || prev === 'brest') return plan(['hopOut', { dur: 700 }], ['stretch', { dur: 2600 }], yawnItem())
    if (companion) return companionNext(prev)
    if (demo) return demoNext()
    const canHunt = cat.row === 1 && cat.x < HOLE_X - 110 && mouse.state === 'gone'
    const settled = now < settledUntil
    const sleepy = env.night ? 2.5 : 1 // nachts schläft sie mehr …
    const move = (settled ? 0.05 : 1) * (env.night ? 0.3 : 1) // … und läuft weniger herum
    const fun = (settled ? 0.3 : 1) * (env.night ? 0.3 : 1)
    // Ruhekette vorbei: aufstehen und etwas unternehmen (laufen, springen, trinken, jagen …), dann wieder ausruhen.
    const wake = !settled && calm().settle[1] > 0 && RESTING.includes(prev) ? 0 : 1
    const options = [
      ['walk', (prev === 'walk' ? 2 : 5) * move],
      ['jump', 2.5 * move],
      ['sit', (prev === 'walk' ? 2 : 1) * wake],
      ['groom', (prev === 'sit' ? 5 : prev === 'groom' ? 0 : 2) * wake],
      ['roll', (prev === 'roll' ? 0 : 1.2) * wake],
      ['rest', (prev === 'rest' ? 0 : 1) * wake],
      ['stretch', prev === 'stretch' ? 0 : 0.8],
      ['sleep', (prev === 'sit' || prev === 'groom' || prev === 'rest' ? 1 : 0.3) * wake * sleepy],
      ['yawn', (prev === 'sit' || prev === 'groom' || prev === 'rest' ? 0.7 : 0) * wake],
      ['hunt', canHunt ? 1.8 * fun : 0],
      ['window', cat.row === 0 && prev !== 'window' ? 1.5 * (settled ? 0.3 : 1) : 0],
      ['drink', cat.row === 1 && prev !== 'drink' ? 1.2 * (settled ? 0.3 : 1) : 0],
      ['basket', cat.row === 1 ? 1.2 * wake * sleepy : 0],
      ['scratch', cat.row === 1 && prev !== 'scratch' ? 1.2 * fun : 0],
      ['play', cat.row === 1 && prev !== 'play' ? 1.5 * fun : 0],
      ['knock', cat.row === 0 && mug.state === 'shelf' && mug.alpha >= 1 ? 1.4 * fun : 0],
      ['glass', prev !== 'glass' ? 0.8 * fun : 0],
      ['outing', prev !== 'outing' ? 0.7 * move : 0],
    ]
    let r = Math.random() * options.reduce((sum, [, w]) => sum + w, 0)
    let [name] = options.find(([, w]) => (r -= w) < 0) ?? options[0]
    if (prev === 'miss') name = 'sit' // nach dem Fehlsprung verdutzt zum Loch schauen
    // Vor dem Körbchen schläft sie nicht auf dem Boden, sondern legt sich hinein.
    if ((name === 'sleep' || name === 'rest') && cat.row === 1 && Math.abs(cat.x - BASKET.x) < 50) name = 'basket'
    // Zur Ruhe kommen: eine Weile bevorzugt Ruhezustände aneinanderreihen.
    if (RESTING.includes(name) && !settled) settledUntil = now + rand(...calm().settle)
    return start(name)
  }

  // Aktion beginnen (mode: Variante, z. B. beim Körbchen). false = erst einmal nur mittig auf die Taste gegangen.
  function start(name, mode) {
    // Vor dem Körbchen nicht auf dem Boden schlafen (sähe aus, als läge sie obendrauf): eine Taste weiter
    if (!companion && (name === 'sleep' || name === 'rest') && cat.row === 1 && Math.abs(cat.x - BASKET.x) < 50) {
      walkTo(BASKET.x + (Math.random() < 0.5 ? -1 : 1) * (KEY_SIZE + GAP))
      return false
    }
    // Für Aktionen im Stand erst mittig auf eine Taste gehen, sonst verschwindet die Katze halb in der Lücke.
    const inKey = cat.x % (KEY_SIZE + GAP)
    if (!['walk', 'jump', 'window', 'drink', 'basket', 'scratch', 'play', 'knock', 'outing'].includes(name) && Math.abs(inKey - KEY_SIZE / 2) > 12) {
      walkTo(Math.round((cat.x - KEY_SIZE / 2) / (KEY_SIZE + GAP)) * (KEY_SIZE + GAP) + KEY_SIZE / 2)
      return false
    }
    switch (name) {
      case 'walk': {
        let tx
        do tx = rand(30, width - 30)
        while (Math.abs(tx - cat.x) < 40)
        return walkTo(tx)
      }
      case 'outing': {
        // zum nächsten Rand hinaus (in ihrer Reihe), eine Weile weg, dann wieder herein
        const side = cat.x < width / 2 ? -1 : 1
        const back = mode ?? (mouse.state === 'gone' && Math.random() < 0.5 ? 'chase' : 'walk')
        return plan(walkItem(side < 0 ? -40 : width + 40), ['offstage', { dur: demo ? 2500 : rand(8000, 30000), back }])
      }
      case 'jump': {
        const ahead = cat.x + cat.dir * 45
        if (ahead < 30 || ahead > width - 30) cat.dir *= -1
        const row = 1 - cat.row
        const up = row === 0
        // Landepunkt gut auf einer Taste (nicht am Rand einer Lücke)
        const reach = up ? [18, 34] : [30, 55]
        const spots = []
        for (let d = reach[0]; d <= reach[1]; d++) if (onKey(cat.x + cat.dir * d, 14)) spots.push(cat.x + cat.dir * d)
        const x1 = clamp(spots.length ? pick(spots) : cat.x + cat.dir * rand(...reach), 30, width - 30)
        const y1 = FLOORS[row]
        return plan(['jump', { dur: up ? 1650 : 1200, up, x0: cat.x, y0: cat.y, x1, y1, row }])
      }
      case 'hunt': {
        // Die Katze bleibt HUNT_GAP px vor der Maus stehen und landet 14 px davor: Maus so setzen, dass beides
        // (und die Maus selbst) auf einer Taste liegt, nicht im Zwischenraum.
        function huntTarget() {
          const lo = cat.x + (HOLE_X - cat.x) * 0.45
          const hi = cat.x + (HOLE_X - cat.x) * 0.85
          const ok = []
          for (let x = Math.ceil(lo); x <= hi; x++) if (x - HUNT_GAP >= cat.x && onKey(x - HUNT_GAP, 8) && onKey(x - 14, 8) && onKey(x, 4) && x < HOLE_X - 6) ok.push(x)
          return ok.length ? pick(ok) : cat.x + (HOLE_X - cat.x) * rand(0.55, 0.7)
        }
        // Maus kommt aus dem Loch und setzt sich zwischen Katze und Loch; die Katze dreht sich zu ihr.
        Object.assign(mouse, {
          state: 'out', x: HOLE_X, dir: -1, t: 0, phase: 0, cheeky: Math.random() < 0.5,
          target: huntTarget(),
        })
        cat.dir = 1
        return plan(
          ['watch', { dur: 8000 }],
          ['stalk', { phase: 0 }],
          ['wiggle', { dur: rand(900, 1600) }],
          ['pounce', { dur: 640 }],
          ['miss', { dur: 700 }],
        )
      }
      case 'groom':
        return plan(scripted('groom', groomScript()))
      case 'roll':
        return plan(scripted('roll', rollScript()))
      case 'window': // aufs Fensterbrett, hinsetzen, hinausschauen
        return plan(walkItem(WINDOW_X), scripted('window', windowScript()))
      case 'drink': {
        // Rechts neben die Schüssel stellen und zu ihr hin (nach links) trinken: Maul über der Schüssel.
        const x = BOWL_X + 24
        const [, drink] = scripted('drink', drinkScript())
        return plan(walkItem(x), ['drink', { ...drink, dir: -1 }])
      }
      case 'rest':
        return plan(['rest', { dur: rand(...calm().rest) }])
      case 'sit':
        return plan(['sit', { dur: rand(...calm().sit) }])
      case 'stretch':
        return plan(['stretch', { dur: 2600 }])
      case 'sleep':
        return plan(['sleep', { dur: rand(...calm().sleep) }])
      case 'yawn':
        return plan(yawnItem())
      case 'glass': {
        // zum Betrachter drehen, nach vorne gehen, Scheibe … dann umdrehen und schräg wieder nach hinten gehen
        const [, g] = scripted('glass', glassScript())
        return plan(['fstep', { dur: 1300 }], ['glass', g], ['away', { dur: 1300, dir: cat.x < width / 2 ? 1 : -1 }])
      }
      case 'basket': {
        // Ins Körbchen hüpfen, sich einrollen und schlafen – oder nur darin liegen und schnurren.
        const side = cat.x < BASKET.x ? -1 : 1
        mode ??= Math.random() < 0.6 ? 'bsleep' : 'brest'
        const dur = 1.3 * (mode === 'bsleep' ? rand(...calm().sleep) : rand(...calm().rest))
        return plan(walkItem(BASKET.x + side * 32), ['hopIn', { dur: 650, dir: -side }], [mode, { dur }])
      }
      case 'scratch': {
        // Von rechts an den Kratzbaum (links davon stünde sie im Zwischenraum der Tasten).
        const reach = FRAMES.scratch1[2] - FRAMES.scratch1[4]
        const [, s] = scripted('scratch', scratchScript())
        return plan(walkItem(POST.col - 2 + reach), ['scratch', { ...s, dir: -1 }]) // Tatzen an der Sisalsäule
      }
      case 'play': {
        // Wollknäuel: hinlaufen, mit dem Hintern wackeln, draufspringen – dann hinterher und weiter antatzen.
        const toward = () => (ball.x >= cat.x ? 1 : -1)
        // lo/hi/max: erlaubter Abstand zum Knäuel, damit sie nicht in einer Tastenlücke stehen bleibt
        const chase = (dist, lo, hi, max) => ['chase', { dist, lo, hi, max, phase: 0, dur: 9000, dir: toward }]
        const items = [chase(40, 28, 60, 72), ['wiggle', { dur: rand(700, 1300), toy: true }], ['leapBall', { dur: 520 }]]
        for (let i = 0, n = times(2 + Math.floor(rand(0, 3)), mild()); i < n; i++) {
          const [, bat] = scripted('bat', [['sitIdle', rand(300, 700)], ['headTilt', rand(500, 1100)], ['swipe', 380], ['sitIdle', 500]])
          items.push(chase(24, 14, 32, 42), ['bat', { ...bat, dir: toward }])
        }
        items.push(['sit', { dur: rand(3000, 6000) }])
        return plan(...items)
      }
      case 'knock': {
        // Tasse vom Regal schubsen: von rechts (links davon wäre der Zwischenraum), schauen, antippen … bis sie fällt.
        const reach = FRAMES.swipe[2] - FRAMES.swipe[4]
        const script = [['sitIdle', rand(800, 1500)], ['headTilt', rand(1200, 2000)], ['sitIdle', 400]]
        for (let i = 0, n = 2 + Math.floor(rand(0, 2)); i < n; i++) {
          script.push(['swipe', 420], ['sitIdle', rand(500, 1100)])
          if (i < n - 1 && Math.random() < 0.6) script.push(['headTilt', rand(800, 1500)])
        }
        const lastSwipe = script.map(([f]) => f).lastIndexOf('swipe')
        script.splice(lastSwipe + 1, script.length, ['headTilt', 2600], ['sitIdle', 800]) // hinunterschauen
        const [, k] = scripted('knock', script)
        return plan(walkItem(MUG_HOME + reach - 3), ['knock', { ...k, dir: -1, lastSwipe }])
      }
    }
  }

  // ---- Vorführung: [Aktion, Reihe (0 = Regal, 1 = Boden), Variante]; springt bei Bedarf erst hinauf oder hinunter.
  const DEMO = [
    ['walk', 1], ['sit', 1], ['groom', 1], ['yawn', 1], ['drink', 1], ['roll', 1], ['hunt', 1], ['play', 1],
    ['scratch', 1], ['basket', 1, 'brest'], ['glass', 1], ['rest', 1], ['sleep', 1],
    ['window', 0], ['knock', 0], ['glass', 0], ['stretch', 0], ['outing', 0, 'chase'], ['outing', 1, 'walk'],
    ['basket', 1, 'bsleep'],
  ]
  let demoStep = 0
  function demoNext() {
    const [name, row, mode] = DEMO[demoStep % DEMO.length]
    if (cat.row !== row) return start('jump')
    if (name === 'hunt' && (cat.x >= HOLE_X - 110 || mouse.state !== 'gone')) return walkTo(60) // Platz zum Anschleichen
    if (name === 'knock' && mug.state !== 'shelf') Object.assign(mug, { state: 'shelf', x: MUG_HOME, y: MUG_Y, rot: 0, alpha: 0 })
    if (name === 'knock' && mug.alpha < 1) return plan(['sit', { dur: 1600 }]) // Tasse steht gleich wieder oben
    if (start(name, mode) !== false) demoStep++
  }

  // ---- Die vierte Wand: sie dreht sich zum Betrachter, miaut, stellt sich an die „Scheibe“ und kratzt an den Tasten.
  // Kratzspuren und Pfotenabdrücke bleiben eine Weile auf dem Glas (über allem, auch über dem Licht).
  function glassScript() {
    const script = [['frontSit', 1400], ['meow', 600], ['frontSit', 700]]
    if (Math.random() < 0.6) script.push(['meow', 500], ['frontSit', 600])
    script.push(['paws', 900])
    for (let i = 0, n = 2 + Math.floor(rand(0, 3)); i < n; i++) script.push(['scrL', 280], ['paws', 180], ['scrR', 280], ['paws', 180])
    script.push(['paws', 700], ['frontSit', 900], ['boop', 1500], ['frontSit', 1600])
    return script
  }
  const NEAR_SCALE = 1.2 // vorne an der Scheibe: so viel größer …
  const NEAR_DZ = [9, 13] // … und so viel tiefer im Bild (Regal, Boden): sie steht vor der Tafel, die Füße schon unter dem Tastenrand
  const FWALK = ['fwalk1', 'fwalk2', 'fwalk3', 'fwalk4']
  const marks = [] // { kind: 'scratch' | 'print', x, y, age }
  function glassMark(kind, dx, dy, s) {
    marks.push({ kind, x: cat.x + cat.facing * dx * s, y: cat.y + dy * s, age: 0, s })
  }
  function drawMarks(dt) {
    for (let i = marks.length - 1; i >= 0; i--) {
      const m = marks[i]
      m.age += dt
      const life = m.kind === 'scratch' ? 7000 : 5000
      if (m.age >= life || leaving) {
        marks.splice(i, 1)
        continue
      }
      const a = Math.min(1, m.age / 150) * (1 - m.age / life) // erscheint mit der Tatze, verblasst dann
      ctx.save()
      ctx.translate(m.x, m.y)
      if (m.kind === 'scratch') {
        // drei Krallenspuren von oben nach unten, leicht schräg; heller Strich mit dunklem Schatten
        ctx.lineCap = 'round'
        for (const off of [-2.6, 0, 2.6]) {
          for (const [color, w, sh] of [[`rgba(30,30,40,${0.35 * a})`, 1.6, 0.6], [`rgba(255,255,255,${0.75 * a})`, 0.9, 0]]) {
            ctx.strokeStyle = color
            ctx.lineWidth = w
            ctx.beginPath()
            ctx.moveTo(off * m.s + sh, 0)
            ctx.lineTo((off - 1.5) * m.s + sh, 18 * m.s)
            ctx.stroke()
          }
        }
      } else {
        // Pfotenabdruck: Ballen und vier Zehen, wie ein Schmierfleck auf dem Glas
        ctx.fillStyle = `rgba(235,240,255,${0.45 * a})`
        ctx.beginPath()
        ctx.ellipse(0, 1.5, 2.6, 2.1, 0, 0, Math.PI * 2)
        for (const [tx, ty] of [[-2.8, -1.6], [-1, -3], [1, -3], [2.8, -1.6]]) {
          ctx.moveTo(tx + 0.9, ty)
          ctx.ellipse(tx, ty, 0.9, 1.1, 0, 0, Math.PI * 2)
        }
        ctx.fill()
      }
      ctx.restore()
    }
  }

  // Ablauf abspielen: jedes Bild geht kurz aus dem vorigen über; manche wippen leicht.
  function scriptAt(a, e) {
    let start = 0
    let i = 0
    while (i < a.script.length - 1 && e >= start + a.script[i][1]) start += a.script[i++][1]
    return { i, start }
  }
  const WOBBLE = { lickBack: 0.04, roll4: 0.05, roll5: 0.06, roll6: 0.06, win6: 0.02 }
  function play(a, e) {
    const { i, start } = scriptAt(a, e)
    const [frame] = a.script[i]
    bowlRipple = frame === 'drink3' || frame === 'drink4'
    const cur = [layer(frame, { rot: Math.sin(e / 170) * (WOBBLE[frame] ?? 0) })]
    const fade = Math.min(1, (e - start) / 120)
    return i > 0 && fade < 1 ? blend([layer(a.script[i - 1][0])], cur, ease(fade)) : cur
  }

  // Kleine Lebenszeichen in langen Ruhezuständen: ab und zu blinzeln, zum Betrachter schauen, Schwanzspitze heben.
  // events: [Bild, min ms, max ms, Gewicht, Überblendzeit ms]
  const IDLE = {
    sit: ['sitIdle', [['sitBlink', 140, 240, 3, 50], ['sitLook', 1500, 3500, 1.5, 140], ['sitTail', 500, 900, 1.5, 110],
      ['sitEar', 260, 420, 1.5, 60], ['headTilt', 1200, 2400, 0.7, 160], ['yawn', 1300, 1800, 0.4, 220]]],
    rest: ['loafDoze', [['loafLook', 1500, 3500, 1, 180]]], // döst; Grundbild aus demselben Bogen wie loafLook
  }
  function idle(a, e, kind, o) {
    const [base, events] = IDLE[kind]
    a.ev ??= { at: rand(1500, 4000) }
    if (!a.ev.frame && e >= a.ev.at) {
      let r = Math.random() * events.reduce((sum, ev) => sum + ev[3], 0)
      const [frame, lo, hi, , fadeMs] = events.find((ev) => (r -= ev[3]) < 0) ?? events[0]
      a.ev = { frame, start: e, end: e + rand(lo, hi), fadeMs }
    }
    if (a.ev.frame && e >= a.ev.end) {
      a.prevEv = a.ev
      a.ev = { at: e + rand(2500, 7000) }
    }
    const ev = a.ev.frame ? a.ev : null
    if (ev) return blend([layer(base, o)], [layer(ev.frame, o)], ease(Math.min(1, (e - ev.start) / ev.fadeMs)))
    const p = a.prevEv
    if (p && e - p.end < p.fadeMs) return blend([layer(p.frame, o)], [layer(base, o)], ease((e - p.end) / p.fadeMs))
    return [layer(base, o)]
  }

  // Je Aktion: Ebenen für die verstrichene Zeit e (ms); bewegt dabei die Katze.
  const ACTIONS = {
    // Über Zwischenbilder von einer Pose zur nächsten, jedes geht fließend ins folgende über.
    trans: (a, e) => sequence(a.steps, (e / a.dur) * (a.steps.length - 1)),

    // Wie eine echte Katze: Kopf voran, Vorderpfoten treten herum, der Körper biegt sich zum U,
    // das Hinterteil schwingt nach. Von links nach rechts gespiegelt – auch so eine echte Drehung.
    turn: (a, e) => sequence(TURN, (e / a.dur) * (TURN.length - 1)),

    walk(a, e, dt) {
      // sanft anlaufen (erste ~300 ms) und auf den letzten Pixeln abbremsen – die Beine folgen dem Weg
      const left = Math.abs(a.tx - cat.x)
      const pace = Math.min(1, 0.35 + e / 450) * clamp(0.35 + left / 14, 0, 1)
      const step = a.speed * pace * dt
      cat.x += cat.dir * step
      if ((cat.dir > 0 && cat.x >= a.tx) || (cat.dir < 0 && cat.x <= a.tx)) {
        cat.x = a.tx
        a.done = true
      }
      a.phase += step / 7 // ein Laufbild je 7 px: Pfoten rutschen nicht, beim Rennen wechseln die Bilder schneller
      return [layer(WALK[Math.floor(a.phase) % WALK.length])]
    },

    // Davonrennen: zwei, drei Schritte antraben, dann galoppieren (ein Galoppsprung ≈ 60 px).
    exit(a, e, dt) {
      const speed = Math.min(0.17, 0.05 + e * 0.0004)
      cat.x += cat.dir * speed * dt
      if (cat.x < -45 || cat.x > width + 45) a.done = true
      if (speed < 0.1) {
        a.phase += (speed * dt) / 7
        return [layer(WALK[Math.floor(a.phase) % WALK.length])]
      }
      a.gallop = (a.gallop ?? 0) + (speed * dt) / 10
      return [layer(RUN[Math.floor(a.gallop) % RUN.length])]
    },

    // Draußen (nicht im Bild). Am Ende kommt sie wieder: gemütlich in einer Reihe oder unten hinter der Maus her.
    offstage(a, e) {
      if (e + 60 >= a.dur && !a.planned) {
        a.planned = true
        a.done = true
        if (a.back === 'chase') {
          // Maus flitzt von links herein zum Loch, die Katze galoppiert hinterher und kommt zu spät
          Object.assign(cat, { row: 1, y: FLOORS[1], x: -60, dir: 1, facing: 1, pose: 'stand' })
          Object.assign(mouse, { state: 'runIn', x: -12, dir: 1, t: 0, phase: 0, cheeky: Math.random() < 0.6 })
          queue = [['chaseIn', { phase: 0 }], ['holeWatch', { dur: rand(2500, 4500) }], ['sit', { dur: rand(2000, 4000) }]]
        } else {
          const row = Math.random() < 0.7 ? 1 : 0
          const left = Math.random() < 0.5
          Object.assign(cat, { row, y: FLOORS[row], x: left ? -40 : width + 40, dir: left ? 1 : -1, facing: left ? 1 : -1, pose: 'stand' })
          const spots = []
          for (let x = 30; x <= width - 30; x++) if (onKey(x, 14)) spots.push(x)
          queue = [walkItem(pick(spots.filter((x) => (left ? x < width * 0.7 : x > width * 0.3))))].filter(Boolean)
        }
      }
      return []
    },

    // Hereinrennen (Mitbewohner): im Galopp herein, kurz vor dem Ziel abbremsen und in den Schritt fallen.
    runIn(a, e, dt) {
      const left = (a.tx - cat.x) * cat.dir
      const speed = left > 25 ? 0.15 : Math.max(0.05, 0.15 * (left / 25)) // kurz abbremsen, nicht schleichen
      cat.x += cat.dir * Math.min(Math.max(left, 0), speed * dt)
      if (left < 1) {
        cat.x = a.tx
        a.done = true
      }
      if (speed > 0.07) {
        a.gallop = (a.gallop ?? 0) + (speed * dt) / 10
        return [layer(RUN[Math.floor(a.gallop) % RUN.length])]
      }
      a.phase += (speed * dt) / 7
      return [layer(WALK[Math.floor(a.phase) % WALK.length])]
    },

    // Hinter der Maus her: Galopp, die Maus ist schneller; vor dem Loch abbremsen.
    chaseIn(a, e, dt) {
      const stop = HOLE_X - 46
      const left = stop - cat.x
      const speed = left > 60 ? 0.13 : Math.max(0.02, 0.13 * (left / 60))
      cat.x = Math.min(stop, cat.x + speed * dt)
      if (left < 1) a.done = true
      if (speed > 0.08) {
        a.gallop = (a.gallop ?? 0) + (speed * dt) / 10
        return [layer(RUN[Math.floor(a.gallop) % RUN.length])]
      }
      a.phase += (speed * dt) / 7
      return [layer(WALK[Math.floor(a.phase) % WALK.length])]
    },

    // Geduckt vor dem Mauseloch lauern (die Maus schaut vielleicht noch frech heraus).
    holeWatch(a, e) {
      if (!a.peeked && e > 900 && mouse.cheeky && mouse.state === 'gone') {
        a.peeked = true
        Object.assign(mouse, { state: 'peek', t: 0, x: HOLE_X - 4 })
      }
      const tail = Math.sin(e / 180) * 0.6 // Hinterteil zuckt
      return [layer('crouch', { dx: tail, sy: 0.97 + Math.sin(e / 600) * 0.01 })]
    },

    // Sprung zwischen Boden und Regal, wie eine echte Katze.
    // Hinauf: ducken und hinaufpeilen (Hinterteil zuckt), abstoßen, fast senkrecht steigen, über die Kante greifen,
    // mit den Vorderpfoten zuerst landen. Hinunter: ducken, nach vorn abstoßen, kopfüber hinab, landen.
    jump(a, e) {
      const AIM = a.up ? 760 : 380 // ducken und zielen
      const PUSH = a.up ? 110 : 0 // Abstoß: Hinterbeine noch am Boden
      const FLY = a.up ? 470 : 520
      const fade = (from, to, k) => (k >= 1 ? to : blend(from, to, ease(k)))
      if (e < AIM) {
        if (!a.up) return [layer('crouch', { sy: 1 - 0.08 * Math.sin((Math.PI / 2) * (e / AIM)) })]
        // Hinterteil zuckt kurz vor dem Sprung (Gewicht auf die Hinterbeine verlagern)
        const w = e > 330 && e < 620 ? Math.sin((e - 330) / 32) * 0.8 : 0
        return fade([layer('crouch')], [layer('jumpAim', { dx: w, sy: 1 - 0.05 * Math.min(1, e / 400) })], e / 160)
      }
      if (e < AIM + PUSH) return fade([layer('jumpAim', { sy: 0.95 })], [layer('jumpLaunch')], (e - AIM) / 60)
      if (e < AIM + PUSH + FLY) {
        const k = (e - AIM - PUSH) / FLY
        if (a.up) {
          // fast senkrecht hinauf, oben ein Stück über die Kante nach vorn; knapp über dem Brett ausrollen
          const ky = 1 - (1 - k) ** 2.2
          cat.y = a.y0 + (a.y1 - 6 - a.y0) * ky + 6 * Math.max(0, (k - 0.8) / 0.2) ** 2
          cat.x = a.x0 + (a.x1 - a.x0) * ease(Math.max(0, (k - 0.25) / 0.75))
          if (k < 0.18) return fade([layer('jumpLaunch')], [layer('jumpRise')], k / 0.18)
          if (k < 0.62) return [layer('jumpRise')]
          return fade([layer('jumpRise')], [layer('jumpReach')], (k - 0.62) / 0.12)
        }
        // hinunter: kurz nach vorn hinaus, dann kopfüber hinab
        cat.x = a.x0 + (a.x1 - a.x0) * k
        cat.y = a.y0 + (a.y1 - a.y0) * k * k - 10 * Math.sin(Math.PI * Math.min(1, k / 0.6))
        if (k < 0.3) return fade([layer('crouch')], [layer('jumpReach')], k / 0.12)
        return fade([layer('jumpReach')], [layer('jumpDown')], (k - 0.3) / 0.15)
      }
      // Landung: Vorderpfoten zuerst, die Hinterbeine kommen nach; dann ducken
      cat.x = a.x1
      cat.y = a.y1
      cat.row = a.row
      const l = e - AIM - PUSH - FLY
      if (l < 220) return fade([layer(a.up ? 'jumpReach' : 'jumpDown')], [layer('jumpLand', { sy: 1 - 0.06 * Math.sin(Math.PI * Math.min(1, l / 220)) })], l / 90)
      return fade([layer('jumpLand')], [layer('crouch')], (l - 220) / 200)
    },

    sit: (a, e) => idle(a, e, 'sit', { sy: 1 + Math.sin(e / 650) * 0.012 }),

    groom: play,
    window: play,
    drink: play,
    roll: play,

    rest: (a, e) => idle(a, e, 'rest', { sy: 1 + Math.sin(e / 700) * 0.015 }),

    stretch(a, e) {
      const k = Math.sin(Math.PI * Math.min(1, e / a.dur)) // 0 → 1 → 0
      return [layer('stretch', { sx: 1 + 0.06 * k, sy: 1 - 0.03 * k })]
    },

    sleep(a, e) {
      if (e - (a.lastZ ?? -1e9) > 1100) {
        a.lastZ = e
        zs.push({ x: cat.x + cat.facing * 14, y: cat.y - 28, age: 0 })
      }
      return [layer('sleep', { sy: 1 + Math.sin(e / 700) * 0.03 })] // atmen
    },


    // ---- Mausjagd: hinschauen, anschleichen, mit dem Hintern wackeln, zuschlagen – daneben.
    watch(a, e) {
      if (mouse.state === 'sit' && e > 700) a.done = true
      if (mouse.state === 'gone') a.done = true
      return [layer('stand', { sy: 1 - Math.max(0, Math.sin(e / 500)) * 0.02 })]
    },

    stalk(a, e, dt) {
      const step = 0.02 * dt
      cat.x += cat.dir * step
      a.phase += step / 5
      if (mouse.x - cat.x <= HUNT_GAP || mouse.state === 'gone') a.done = true
      const k = a.phase % 2
      const [p, q] = k < 1 ? ['stalk1', 'stalk2'] : ['stalk2', 'stalk1']
      return blend([layer(p)], [layer(q)], ease(k % 1))
    },

    wiggle(a, e) {
      if (!a.toy && mouse.state === 'gone') a.done = true
      const w = Math.sin(e / 55) * Math.min(1, e / 300)
      return [layer('wiggle', { dx: w * 1.2, rot: w * 0.03 })]
    },

    pounce(a, e) {
      const FLY = 380 // weiter Satz aus sicherem Abstand
      if (!a.started) {
        a.started = true
        a.x0 = cat.x
        a.x1 = Math.max(cat.x, mouse.x - 14)
        if (mouse.state !== 'gone') mouse.state = 'flee'
      }
      if (e < FLY) {
        const k = e / FLY
        cat.x = lerp(a.x0, a.x1, k)
        cat.y = FLOORS[1] - Math.sin(Math.PI * k) * 20
        return [layer('leap', { rot: (k - 0.5) * 0.5 })]
      }
      cat.x = a.x1
      cat.y = FLOORS[1]
      return blend([layer('leap')], [layer('pounce')], ease(Math.min(1, (e - FLY) / 100)))
    },

    miss: () => [layer('pounce')],

    // ---- Neu gegenüber der ersten Katze
    scratch: play,
    yawn: play,

    knock(a, e) {
      const { i } = scriptAt(a, e)
      if (i !== a.lastI) {
        a.lastI = i
        if (a.script[i][0] === 'swipe' && mug.state === 'shelf') {
          if (i === a.lastSwipe) Object.assign(mug, { state: 'fall', vx: cat.facing * 0.008, vy: -0.02, spin: cat.facing * 0.012 })
          else {
            mug.x += cat.facing * 1.5
            mug.wob = now
          }
        }
      }
      return play(a, e)
    },

    // Zum Wollknäuel, bis es in Tatzenreichweite liegt (rollt es hinter sie, setzt die nächste Aktion neu an).
    chase(a, e, dt) {
      const tx = ball.x - cat.dir * keyDist(ball.x, cat.dir, a.dist, a.lo, a.hi, a.max, 8)
      if ((tx - cat.x) * cat.dir < -6) a.done = true
      const left = Math.abs(tx - cat.x)
      const step = Math.min(left, (left > 40 ? 0.075 : 0.035) * dt)
      cat.x += Math.sign(tx - cat.x) * step
      a.phase += step / 7
      if (left < 2 && Math.abs(ball.vx) < 0.01) a.done = true
      return [layer(left < 1 ? 'stand' : WALK[Math.floor(a.phase) % WALK.length])]
    },

    leapBall(a, e) {
      const FLY = 300
      if (!a.started) {
        a.started = true
        a.x0 = cat.x
        a.x1 = clamp(ball.x - cat.dir * keyDist(ball.x, cat.dir, 12, 4, 22, 22, 6), 20, width - 20)
      }
      if (e < FLY) {
        const k = e / FLY
        cat.x = lerp(a.x0, a.x1, k)
        cat.y = FLOORS[1] - Math.sin(Math.PI * k) * 12
        return [layer('leap', { rot: (k - 0.5) * 0.5 })]
      }
      if (!a.kicked) {
        a.kicked = true
        ball.vx = cat.dir * rand(0.07, 0.12)
      }
      cat.x = a.x1
      cat.y = FLOORS[1]
      return blend([layer('leap')], [layer('pounce')], ease(Math.min(1, (e - FLY) / 100)))
    },

    bat(a, e) {
      const { i } = scriptAt(a, e)
      if (a.script[i][0] === 'swipe' && !a.hit) {
        a.hit = true
        if (Math.abs(ball.x - cat.x) < 46) ball.vx = cat.facing * rand(0.05, 0.1)
      }
      return play(a, e)
    },

    // Ins Körbchen: kurz ducken, hineinhüpfen, sich hinlegen.
    hopIn(a, e) {
      if (!a.started) {
        a.started = true
        a.x0 = cat.x
        a.y0 = cat.y
      }
      const k = Math.min(1, e / a.dur)
      cat.x = lerp(a.x0, BASKET.x, k)
      cat.y = lerp(a.y0, BASKET.y, k) - Math.sin(Math.PI * k) * 14
      if (k > 0.5) cat.inBasket = true
      if (k < 0.25) return [layer('crouch', { sy: 1 - 0.08 * (k / 0.25) })]
      if (k < 0.85) return blend([layer('crouch', { sy: 0.92 })], [layer('leap', { rot: (k - 0.55) * 0.8 })], ease(Math.min(1, (k - 0.25) / 0.15)))
      return blend([layer('leap')], [layer('loaf')], ease((k - 0.85) / 0.15))
    },
    bsleep: (a, e) => ACTIONS.sleep(a, e),

    glass(a, e) {
      const s = cat.scale
      const { i } = scriptAt(a, e)
      if (i !== a.lastI) {
        a.lastI = i
        const frame = a.script[i][0]
        // Pfotenlagen relativ zum Anker (aus den rosa Ballen im Atlas gemessen)
        if (frame === 'scrL') glassMark('scratch', 14, -44, s)
        if (frame === 'scrR') glassMark('scratch', -14, -44, s)
        if (frame === 'paws' && !a.printed) {
          a.printed = true
          glassMark('print', -14, -42, s)
          glassMark('print', 15, -41, s)
        }
        if (frame === 'boop') glassMark('print', 9.7, -30, s)
      }
      return play(a, e)
    },

    // Auf den Betrachter zu: Schritt für Schritt näher (größer und etwas tiefer im Bild).
    fstep(a, e) {
      if (!a.started) {
        a.started = true
        a.s0 = cat.scale
        a.z0 = cat.dz
      }
      const k = Math.min(1, e / a.dur)
      cat.scale = lerp(a.s0, NEAR_SCALE, k)
      cat.dz = lerp(a.z0, NEAR_DZ[cat.row], k)
      return [layer(FWALK[Math.floor(e / 190) % FWALK.length])]
    },

    // Wieder nach hinten: seitlich losgehen und dabei kleiner werden – sie entfernt sich schräg.
    away(a, e, dt) {
      if (!a.started) {
        a.started = true
        a.s0 = cat.scale
        a.z0 = cat.dz
        a.phase = 0
      }
      const k = Math.min(1, e / a.dur)
      cat.scale = lerp(a.s0, 1, ease(k))
      cat.dz = lerp(a.z0, 0, ease(k))
      const step = 0.03 * dt
      cat.x += cat.dir * step
      a.phase += step / 7
      return [layer(WALK[Math.floor(a.phase) % WALK.length])]
    },
    brest(a, e) {
      purr(a, e, -28)
      return idle(a, e, 'rest', { sy: 1 + Math.sin(e / 700) * 0.015 })
    },
    hopOut(a, e) {
      if (!a.started) {
        a.started = true
        a.x0 = cat.x
        a.y0 = cat.y
        a.x1 = clamp(cat.x + cat.facing * 34, 30, width - 30)
      }
      const k = Math.min(1, e / a.dur)
      cat.x = lerp(a.x0, a.x1, k)
      cat.y = lerp(a.y0, FLOORS[1], k) - Math.sin(Math.PI * k) * 12
      if (k > 0.45) cat.inBasket = false
      if (k < 0.2) return [layer('crouch', { sy: 1 - 0.08 * (k / 0.2) })]
      if (k < 0.8) return blend([layer('crouch', { sy: 0.92 })], [layer('leap', { rot: (0.5 - k) * 0.6 })], ease(Math.min(1, (k - 0.2) / 0.15)))
      return blend([layer('leap')], [layer('crouch')], ease((k - 0.8) / 0.2))
    },
  }

  // ---- Mitbewohner-Modus: freie Tasten, dorthin gehen oder springen
  const keyAt = (x, row) => {
    const col = Math.floor(x / PITCH)
    return col >= 0 && col < 3 && x - col * PITCH <= KEY_SIZE ? row * 3 + col : null
  }
  // freie Plätze als { x (Tastenmitte), row }
  const freeSpots = (row) =>
    [...freeKeys()].filter((i) => row == null || Math.floor(i / 3) === row).map((i) => ({ x: (i % 3) * PITCH + KEY_SIZE / 2, row: Math.floor(i / 3) }))
  const freeHere = () => freeKeys().has(keyAt(cat.x, cat.row))

  // Zu einer freien Taste in der anderen Reihe: hinauf- bzw. hinunterspringen (Sprungweite wie sonst), dann hingehen.
  function jumpTo(spot) {
    const up = spot.row === 0
    const [lo, hi] = up ? [18, 34] : [30, 55]
    const side = spot.x === cat.x ? cat.facing : Math.sign(spot.x - cat.x)
    const dx = clamp(Math.abs(spot.x - cat.x), lo, hi)
    const x1 = clamp(cat.x + side * dx, 30, width - 30)
    cat.dir = side
    return plan(['jump', { dur: up ? 1650 : 1200, up, x0: cat.x, y0: cat.y, x1, y1: FLOORS[spot.row], row: spot.row }], walkItem(spot.x, x1))
  }

  // Steht sie nicht (mehr) auf einer freien Taste: zur nächsten freien gehen, sonst in die andere Reihe springen.
  function relocate() {
    const near = (list) => list.sort((a, b) => Math.abs(a.x - cat.x) - Math.abs(b.x - cat.x))[0]
    const same = near(freeSpots(cat.row))
    if (same) return walkTo(same.x)
    const other = near(freeSpots(1 - cat.row))
    if (other) return jumpTo(other)
    return startExit() // keine Taste frei: hinaus – sie kommt wieder, sobald eine frei ist
  }

  // Wieder hereinkommen (Mitbewohner): auf der Seite, wo sie hinausgelaufen ist, in der Reihe ihres Ziels
  function companionEnter() {
    const spots = freeSpots()
    if (!spots.length) return
    const edge = exitSide < 0 ? 0 : width
    const spot = spots.sort((a, b) => Math.abs(a.x - edge) - Math.abs(b.x - edge))[0]
    gone = false
    Object.assign(cat, { row: spot.row, y: FLOORS[spot.row], x: edge + exitSide * 35, pose: 'stand', facing: -exitSide, dir: -exitSide, scale: 1, dz: 0, inBasket: false })
    shown = []
    plan(['runIn', { tx: spot.x, phase: 0 }])
  }

  // Auftritt in der Wohnung: von links oder rechts auf zufälliger Reihe hereinlaufen.
  function roomEntrance() {
    gone = false
    cat.row = demo || Math.random() < 0.5 ? 1 : 0 // Vorführung beginnt am Boden
    cat.y = FLOORS[cat.row]
    cat.x = Math.random() < 0.5 ? -35 : width + 35
    cat.facing = cat.x < 0 ? 1 : -1
    Object.assign(cat, { scale: 1, dz: 0, inBasket: false, pose: 'stand' })
    shown = []
    walkTo(rand(60, width - 60))
  }

  // Aktuelle Pose festhalten, wenn eine Aktion mittendrin abgebrochen wird
  function holdPose() {
    if (act.name === 'trans') {
      const k = Math.min(1, (now - act.t0) / act.dur)
      cat.pose = act.steps[Math.round(k * (act.steps.length - 1))]
    } else if (act.script) cat.pose = act.script[scriptAt(act, now - act.t0).i][0]
    else if (act.name !== 'walk') cat.pose = POSE_OUT[act.name] ?? POSE_IN[act.name]
  }
  // Was nur in der Wohnung geht (Möbel, Maus, Tasse …) – beim Wechsel zum Mitbewohner abbrechen
  const ROOM_ONLY = ['window', 'drink', 'scratch', 'knock', 'watch', 'stalk', 'wiggle', 'miss', 'chase', 'bat', 'brest', 'holeWatch', 'glass', 'fstep', 'away']

  // Nächste Aktion im Mitbewohner-Modus: nur, was ohne Möbel geht.
  function companionNext(prev) {
    if (!freeHere()) return relocate()
    const here = keyAt(cat.x, cat.row)
    const same = freeSpots(cat.row).filter((sp) => keyAt(sp.x, sp.row) !== here)
    const other = freeSpots(1 - cat.row)
    const settled = now < settledUntil
    const sleepy = env.night ? 2.5 : 1
    const move = (settled ? 0.05 : 1) * (env.night ? 0.3 : 1)
    const fun = (settled ? 0.3 : 1) * (env.night ? 0.3 : 1)
    const wake = !settled && calm().settle[1] > 0 && RESTING.includes(prev) ? 0 : 1
    const options = [
      ['walk', same.length ? (prev === 'walk' ? 2 : 5) * move : 0],
      ['jump', other.length ? 2.5 * move : 0],
      ['sit', (prev === 'walk' ? 2 : 1) * wake],
      ['groom', (prev === 'sit' ? 5 : prev === 'groom' ? 0 : 2) * wake],
      ['roll', (prev === 'roll' ? 0 : 1.2) * wake],
      ['rest', (prev === 'rest' ? 0 : 1) * wake],
      ['stretch', prev === 'stretch' ? 0 : 0.8],
      ['sleep', (prev === 'sit' || prev === 'groom' || prev === 'rest' ? 1 : 0.3) * wake * sleepy],
      ['yawn', (prev === 'sit' || prev === 'groom' || prev === 'rest' ? 0.7 : 0) * wake],
      ['glass', prev !== 'glass' ? 0.6 * fun : 0],
    ]
    let r = Math.random() * options.reduce((sum, [, w]) => sum + w, 0)
    const [name] = options.find(([, w]) => (r -= w) < 0) ?? options[2]
    if (RESTING.includes(name) && !settled) settledUntil = now + rand(...calm().settle)
    if (name === 'walk') return walkTo(pick(same).x)
    if (name === 'jump') return jumpTo(pick(other))
    return start(name)
  }

  if (companion) {
    // Beim Start der App ist sie noch nicht da: erst nach einer Weile kommt sie (sobald eine Taste frei ist) hereingelaufen.
    Object.assign(cat, { row: 1, y: FLOORS[1], x: -35, pose: 'stand', facing: 1 })
    cat.dir = cat.facing
    plan(['sit', { dur: 1000 }])
    gone = true
    exitSide = Math.random() < 0.5 ? -1 : 1
    reenterAt = options.firstEnter ?? rand(20000, 60000)
  } else roomEntrance()

  const draw = (t) => {
    const dt = tick(t)
    now = t
    updateEnv()
    // Bildschirm gesperrt: ruhiges Sitzen oder Lauern abbrechen und schlafen gehen; Schlaf verlängern, solange gesperrt.
    // Nach dem Entsperren wacht sie manchmal bald auf (strecken, gähnen), meist schläft sie weiter.
    const locked = asleep() && !leaving
    const napping = act.name === 'sleep' || act.name === 'bsleep'
    if (locked && !gone && ['sit', 'rest', 'watch', 'holeWatch', 'brest'].includes(act.name) && now - act.t0 > 400) {
      queue = []
      act.done = true
    }
    if (locked && napping && act.dur - (now - act.t0) < 2000) act.dur += 10000
    // Ganz selten (alle paar Viertelstunden) wacht sie trotzdem auf und sucht sich einen anderen Schlafplatz.
    if (!locked) shiftAt = shift = null
    else if (napping && !gone && !shift) {
      shiftAt ??= now + rand(...shiftEvery)
      if (now >= shiftAt && !(companion && !freeHere())) {
        shiftAt = null
        shift = 'wake'
        queue = []
        act.done = true
      }
    }
    // Mitbewohner: ihre Taste wurde belegt (Projekt zugewiesen, geblättert, Seite ohne freie Taste) – aufstehen und
    // eine freie suchen (oder hinaus). Aus dem Schlaf erst nach einem Moment (beim schnellen Durchblättern liegen bleiben).
    // Unterwegs zu einer freien Taste (über eine belegte hinweg, nach dem Sprung) ist sie nicht verloren.
    const goal = act.name === 'walk' ? act : queue.find(([n]) => n === 'walk')?.[1]
    const enRoute = goal != null && freeKeys?.().has(keyAt(goal.tx, cat.row))
    const lost = companion && !gone && !leaving && !freeHere() && !enRoute
    if (!lost) notFreeSince = null
    else notFreeSince ??= now
    const napTime = ['sleep', 'bsleep'].includes(act.name) ? 1200 : 300
    if (lost && now - notFreeSince > napTime) {
      queue = [] // was danach geplant war, gilt nicht mehr
      // Sprung, Drehung, Übergang fertig machen (danach sucht sie neu), alles andere gleich abbrechen
      if (!['runIn', 'jump', 'exit', 'turn', 'trans'].includes(act.name) && (act.name === 'walk' || now - act.t0 > 300)) act.done = true
    }
    // Mitbewohner draußen: wieder herein, sobald eine Taste frei ist
    if (companion && gone) {
      if (!freeSpots().length) freeSince = null
      else {
        freeSince ??= now
        if (now >= reenterAt && now - freeSince >= enterDelay) {
          freeSince = null
          companionEnter()
        }
      }
    }
    // Entsperrt: manchmal wacht sie davon auf, meist schläft sie einfach weiter (so lange wie ein normaler Schlaf)
    if (!locked && wasLocked && napping)
      act.dur = now - act.t0 + (Math.random() < 0.3 ? rand(1500, 4000) : rand(...calm().sleep))
    wasLocked = locked
    if (!gone && (act.done || now - act.t0 >= act.dur)) finish()
    const e = now - act.t0
    let layers = gone ? [] : ACTIONS[act.name](act, e, dt)
    if (e < BLEND_MS && !gone) layers = blend(from, layers, ease(e / BLEND_MS))
    shown = layers
    updateMouse(dt)
    updateMug(dt)
    updateBall(dt)

    const shaded = !companion && makeShade(dt) && !leaving
    const out = ctx
    // Abgang und Mitbewohner: durchsichtig, darunter liegen die Tastenbilder (freie Tasten sind schwarz)
    if (leaving || handedOver || companion) ctx.clearRect(0, 0, width, height)
    else {
      drawSky(dt)
      drawStar(dt)
      ctx.drawImage(room, 0, 0)
      drawClock()
      drawMouse()
      drawBall()
      drawMug()
    }
    if (shaded) {
      out.drawImage(shadeRoom, 0, 0)
      ctx = front.getContext('2d') // Katze & Co. erst auf eine eigene Ebene
      ctx.clearRect(0, 0, width, height)
    }
    for (const l of layers) drawLayer(l)
    if (!leaving && !companion) {
      if (cat.inBasket) {
        const [px, py, pw, ph] = PROPS.basketFront // Vorderwand des Korbs vor der Katze
        ctx.drawImage(props, px, py, pw, ph, BASKET.fx, BASKET.fy, pw, ph)
      }
      drawBowl()
    }
    if (shaded) {
      ctx.globalCompositeOperation = 'source-atop'
      ctx.drawImage(shadeAll, 0, 0)
      ctx.globalCompositeOperation = 'source-over'
      ctx = out
      ctx.drawImage(front, 0, 0)
    }
    if (!leaving && !companion) drawGlow()
    bowlRipple = false
    drawHearts(dt)

    ctx.fillStyle = '#e0e7ff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (let i = zs.length - 1; i >= 0; i--) {
      const z = zs[i]
      z.age += dt
      const k = z.age / 2600
      if (k >= 1 || leaving) {
        zs.splice(i, 1)
        continue
      }
      ctx.globalAlpha = 1 - k
      ctx.font = `bold ${Math.round(8 + k * 8)}px ${FONT}`
      ctx.fillText('z', z.x + Math.sin(z.age / 400) * 3 + k * 8, z.y - k * 30)
    }
    ctx.globalAlpha = 1
    drawMarks(dt)
  }

  // Taste gedrückt: Hintergrund (und Maus) weg, die Katze steht auf und rennt aus dem Bild.
  // Ein Sprung, eine Drehung oder ein Satz auf die Maus wird noch zu Ende gebracht, alles andere sofort abgebrochen.
  draw.leave = () => {
    if (leaving) return
    leaving = true
    mouse.state = 'gone'
    cat.scale = 1 // aus der Tiefe zurück auf die Laufebene
    cat.dz = 0
    if (act.name === 'bsleep' || act.name === 'brest') {
      cat.inBasket = false
      cat.y = FLOORS[1]
    }
    if (['jump', 'turn', 'pounce', 'exit', 'runIn', 'hopIn', 'hopOut', 'leapBall'].includes(act.name)) {
      queue = []
      return
    }
    if (act.name === 'offstage') {
      gone = true // war ohnehin draußen
      return
    }
    holdPose()
    leaveStep()
  }
  draw.done = () => gone || handedOver
  // Unterwegs (Mitbewohner): dann ist sie auch über belegten Tasten zu sehen, sonst nur auf freien
  const MOVING = ['walk', 'runIn', 'jump', 'exit', 'turn', 'trans', 'hopOut', 'away', 'fstep']
  draw.moving = () => !gone && MOVING.includes(act?.name)
  // Über den Tastenbildern zeichnen: unterwegs, oder sie steht noch auf einer belegten Taste (gleich ist sie weg)
  draw.over = () => !gone && (MOVING.includes(act?.name) || (companion != null && !freeHere()))
  draw.gone = () => gone

  // Wohnung (Bildschirmschoner) oder Mitbewohner (freie Tasten) – dieselbe Katze macht einfach weiter.
  draw.setMode = (mode) => {
    if (mode === 'room') {
      companion = null
      leaving = false
      handedOver = false
      leaveTarget = null
      if (gone) roomEntrance()
      return
    }
    if (!freeKeys) return
    companion = { free: freeKeys }
    handedOver = false
    if (leaving) {
      leaving = false
      leaveTarget = null
    }
    mouse.state = 'gone'
    cat.inBasket = false
    if (act.name === 'offstage') {
      gone = true
      exitSide = cat.x < width / 2 ? -1 : 1
      return
    }
    // Was nur in der Wohnung geht, abbrechen; die nächste Aktion sucht ihr eine freie Taste
    if (ROOM_ONLY.includes(act.name) || cat.scale !== 1) {
      holdPose()
      cat.scale = 1
      cat.dz = 0
      queue = []
      act.done = true
    }
  }
  // Schläft sie gerade, rennt sie bei einem Tastendruck nicht davon: der Schoner endet sofort und
  // macht beim nächsten Mal genau hier weiter (siehe createScreensaver).
  draw.stay = () => !leaving && (act?.name === 'sleep' || act?.name === 'bsleep')
  draw.state = () => ({ cat, act: act?.name, mug, ball, env, lampGlow }) // für Tests
  return draw
}
