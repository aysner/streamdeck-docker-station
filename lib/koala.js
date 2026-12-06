// Bildschirmschoner „koala“: eine Koala-Mutter mit Baby lebt in einem Eukalyptusbaum über alle 6 Tasten.
// Der Himmel folgt der echten Uhrzeit in Wien (Sonnenstand, Dämmerung, Mond mit Phase, Sterne).
//
// Eigenständig: teilt bewusst keinen Code mit den anderen Effekten (auch nicht mit der Katze), damit sich
// beide unabhängig weiterentwickeln lassen. Grafiken: lib/assets/koala.png (Figuren) und koala-tree.png
// (Baum), KI-generiert über OpenRouter (openai/gpt-image-2.6-sunburst) und auf Tastengröße verkleinert.
//
// Schnittstelle wie alle Effekte: koala(ctx, layout, options) liefert draw(t) mit draw.leave() und draw.done().
// options.date(): aktuelle Zeit (für Tests); sonst die echte Uhr bzw. KOALA_TIME (ISO-Zeit, läuft ab dort weiter).

import fs from 'node:fs'
import { createCanvas, Image } from '@napi-rs/canvas'
import { FONT } from './render.js'

const TAU = Math.PI * 2
const RAD = Math.PI / 180
const rand = (min, max) => min + Math.random() * (max - min)
const pick = (list) => list[Math.floor(Math.random() * list.length)]
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const lerp = (a, b, k) => a + (b - a) * k
const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2)
const mix = (c1, c2, k) => c1.map((v, i) => Math.round(lerp(v, c2[i], k)))
const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`

/** Zufällige Wahl nach Gewicht: [[name, gewicht], …] */
function weighted(options) {
  let r = Math.random() * options.reduce((sum, [, w]) => sum + w, 0)
  return (options.find(([, w]) => (r -= w) < 0) ?? options.find(([, w]) => w > 0) ?? options[0])[0]
}

function loadImage(name) {
  const img = new Image()
  img.src = fs.readFileSync(new URL(`./assets/${name}`, import.meta.url))
  return img
}

// ---- Sonne und Mond über Wien (vereinfachte astronomische Formeln, auf wenige Minuten genau)
const LAT = 48.2082
const LON = 16.3738

/** Höhe (Grad über dem Horizont) und Azimut (Grad, Nord = 0, Ost = 90) eines Punkts auf der Ekliptik. */
function horizontal(lambda, date) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0
  const eps = (23.439 - 0.0000004 * n) * RAD
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda))
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda))
  const gmst = (((18.697374558 + 24.06570982441908 * n) % 24) + 24) % 24
  const h = gmst * 15 * RAD + LON * RAD - ra // Stundenwinkel
  const phi = LAT * RAD
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h))
  const az = Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) + Math.PI
  return { alt: alt / RAD, az: ((az / RAD) % 360 + 360) % 360 }
}

function sunLongitude(date) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0
  const L = 280.46 + 0.9856474 * n
  const g = (357.528 + 0.9856003 * n) * RAD
  return (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD
}

/** Sonne über Wien: { alt, az } */
export function sunPosition(date) {
  return horizontal(sunLongitude(date), date)
}

/** Mond über Wien: { alt, az, phase } – phase 0 = Neumond, 0.5 = Vollmond. */
export function moonPosition(date) {
  const jd = date.getTime() / 86400000 + 2440587.5
  const phase = ((((jd - 2451550.1) / 29.530588853) % 1) + 1) % 1
  return { ...horizontal(sunLongitude(date) + phase * TAU, date), phase }
}

// ---- Himmelsfarben nach Sonnenhöhe: [Höhe, oben, Horizont]
const SKY = [
  [-18, [5, 8, 22], [11, 18, 48]],
  [-10, [10, 16, 48], [30, 35, 80]],
  [-5, [26, 35, 80], [110, 74, 122]],
  [-1, [43, 63, 122], [240, 138, 93]],
  [3, [74, 115, 192], [255, 179, 107]],
  [10, [79, 143, 224], [168, 212, 245]],
  [25, [59, 130, 246], [191, 227, 255]],
]
function skyColors(alt) {
  if (alt <= SKY[0][0]) return [SKY[0][1], SKY[0][2]]
  for (let i = 1; i < SKY.length; i++) {
    if (alt <= SKY[i][0]) {
      const [a0, t0, b0] = SKY[i - 1]
      const [a1, t1, b1] = SKY[i]
      const k = (alt - a0) / (a1 - a0)
      return [mix(t0, t1, k), mix(b0, b1, k)]
    }
  }
  return [SKY.at(-1)[1], SKY.at(-1)[2]]
}

export function koala(ctx, { width, height }, options = {}) {
  // ---- Zeit
  let tick = 0
  let now = 0
  const startReal = process.env.KOALA_TIME ? Date.parse(process.env.KOALA_TIME) : NaN
  const date = options.date ?? (() => (Number.isNaN(startReal) ? new Date() : new Date(startReal + now)))

  // ---- Bühne (aus dem Baumbild vermessen, Tafel 272 × 176 px)
  // Oberkante der beiden Äste als Kurve [x, y] (aus dem Baumbild vermessen, geglättet; über der Gabel überbrückt):
  // links ein leichter Bogen, rechts steigt der Ast zum Ende hin an.
  const PATH = [
    [40, 65.6], [46, 61.9], [52, 59.1], [58, 57.6], [64, 57], [70, 57], [76, 57.6], [82, 58.8], [88, 60.6],
    [94, 62.9], [100, 65.3], [106, 67], [112, 68.3], [118, 68.8], [124, 68.5], [130, 67.8], [136, 67], [142, 66],
    [148, 64.8], [154, 62.9], [160, 60.6], [166, 59.4], [172, 59], [178, 59.6], [184, 60.4], [190, 60.6],
    [196, 59.9], [202, 58], [208, 56.8], [214, 56], [220, 55], [226, 53.6],
  ]
  function pathY(x) {
    if (x <= PATH[0][0]) return PATH[0][1]
    for (let i = 1; i < PATH.length; i++) {
      const [x1, y1] = PATH[i]
      if (x <= x1) {
        const [x0, y0] = PATH[i - 1]
        return lerp(y0, y1, (x - x0) / (x1 - x0))
      }
    }
    return PATH.at(-1)[1]
  }
  const slope = (x) => (pathY(x + 3) - pathY(x - 3)) / 6
  const GROUND_Y = 171 // Boden im Gras
  const TRUNK_L = 119 // linke und rechte Stammkante (Mitte des Stamms)
  const TRUNK_R = 144
  const TRUNK_X = 131
  const FORK_X = 136 // Astgabel: Lieblingsplatz zum Schlafen
  const BRANCH = [44, 222] // begehbarer Bereich der Äste
  const GROUND = [22, 252]
  const CLING_TOP = pathY(TRUNK_X) + 34 // Füße beim Festhalten oben am Stamm
  const CLING_LOW = GROUND_Y - 4
  const STAND_OFF = 14 // Abstand von der Stammkante beim Stehen daneben
  // Ruheplätze (Tastenmitte bzw. Astgabel), damit sie nicht in der Lücke zwischen zwei Tasten sitzt
  const SPOTS = { branch: [52, 66, 106, FORK_X, 160, 206, 218], ground: [40, 62, 210, 232] }
  const levelY = (level, x) => (level === 'ground' ? GROUND_Y : pathY(x))
  const range = (level) => (level === 'ground' ? GROUND : BRANCH)
  const BLEND_MS = 180

  const tree = loadImage('koala-tree.png')
  const sprites = loadImage('koala.png')
  // [x, y, breite, höhe, anker x, anker y] – Anker: Körpermitte auf der Bodenlinie, beim Klettern die Stammkante.
  // Alle Bilder schauen nach rechts.
  const FRAMES = {
    sit: [0, 0, 29, 40, 14.5, 40.0],
    walk1: [30, 0, 40, 36, 20.0, 36.4],
    walk2: [71, 0, 37, 36, 18.5, 36.4],
    walk3: [109, 0, 40, 36, 20.0, 36.1],
    walk4: [150, 0, 37, 36, 18.5, 36.3],
    sleep: [188, 0, 43, 28, 21.5, 28.5],
    cling: [232, 0, 29, 38, 22.1, 38],
    climb1: [262, 0, 31, 44, 22.3, 44],
    climb2: [294, 0, 29, 35, 23.7, 35],
    climb3: [324, 0, 30, 43, 22.6, 43],
    clingLook: [355, 0, 33, 39, 25.5, 39],
    clingSleep: [389, 0, 33, 40, 25.5, 40],
    reach: [423, 0, 36, 41, 18.0, 41.1],
    bite: [460, 0, 34, 41, 17.0, 41.0],
    chew: [495, 0, 31, 41, 15.5, 41.0],
    yawn: [527, 0, 30, 41, 15.0, 41.3],
    look: [558, 0, 33, 40, 16.5, 39.7],
    blink: [592, 0, 33, 40, 16.5, 39.7],
    scratch1: [626, 0, 31, 40, 15.5, 39.7],
    scratch2: [658, 0, 34, 39, 17.0, 39.3],
    stretch: [693, 0, 35, 43, 17.5, 42.7],
    doze: [729, 0, 36, 38, 18.0, 37.8],
    startle: [766, 0, 38, 42, 19.0, 42.4],
    front: [805, 0, 38, 40, 19.0, 40.3],
    run1: [844, 0, 40, 35, 18.5, 35.0],
    run2: [885, 0, 38, 35, 16.5, 34.5],
    run3: [924, 0, 36, 34, 14.5, 33.8],
    run4: [961, 0, 44, 31, 22.5, 37.2],
    leap: [1006, 0, 38, 37, 16.5, 39.3],
    land: [1045, 0, 38, 30, 16.5, 29.6],
    jRide: [1084, 0, 18, 13, 9.0, 13.5],
    jCling: [1103, 0, 14, 19, 14, 10.5],
    jSit: [1118, 0, 15, 17, 7.5, 17.0],
    jWalk1: [1134, 0, 16, 15, 8.0, 14.9],
    jWalk2: [1151, 0, 15, 15, 7.5, 15.1],
    jSleep: [1167, 0, 17, 14, 8.5, 13.7],
    leaf1: [1185, 0, 23, 22, 11.5, 21.6],
    leaf2: [1209, 0, 31, 14, 15.5, 14.0],
    leaf3: [1241, 0, 15, 20, 7.5, 20.2],
    bird: [1257, 0, 13, 12, 6.5, 11.6],
    birdFly1: [1271, 0, 15, 13, 7.5, 13.5],
    birdFly2: [1287, 0, 15, 12, 7.5, 11.8],
  }
  // Wo sich das Baby an der Mutter festhält (relativ zu ihrem Anker): 'ride' = liegt auf dem Rücken,
  // 'cling' = klammert sich seitlich an den Rücken (wird hinter die Mutter gezeichnet).
  const JOEY_AT = {
    sit: ['cling', -5.5, -24.0],
    walk1: ['ride', -11.8, -18.8],
    walk2: ['ride', -11.8, -18.8],
    walk3: ['ride', -11.8, -18.8],
    walk4: ['ride', -11.8, -18.8],
    sleep: ['ride', -13.5, -18.5],
    cling: ['cling', -16.1, -23],
    climb1: ['cling', -12.3, -27],
    climb2: ['cling', -19.7, -22],
    climb3: ['cling', -9.6, -26],
    clingLook: ['cling', -21.5, -24],
    clingSleep: ['cling', -20.5, -24],
    reach: ['cling', -12.0, -25.1],
    bite: ['cling', -11.0, -25.0],
    chew: ['cling', -9.5, -25.0],
    yawn: ['cling', -9.0, -25.3],
    look: ['cling', -8.5, -23.7],
    blink: ['cling', -8.5, -23.7],
    scratch1: ['cling', -7.5, -23.7],
    scratch2: ['cling', -9.0, -24.3],
    stretch: ['cling', -12.5, -25.7],
    doze: ['cling', -10.0, -22.8],
    startle: ['cling', -7.0, -26.4],
    front: ['peek', -12.0, -33], // von vorn: Baby schaut hinter ihrem Kopf hervor
    run1: ['ride', -10.5, -17.0],
    run2: ['ride', -9.5, -20.5],
    run3: ['ride', -7.5, -18.8],
    run4: ['ride', -14.5, -18.2],
    leap: ['ride', -9.5, -18.3],
    land: ['ride', -9.5, -17.6],
  }
  const WALK = ['walk1', 'walk2', 'walk3', 'walk4']
  const CLIMB = ['climb1', 'climb3', 'climb2', 'climb3']
  const RUN = ['run1', 'run2', 'run3', 'run4']

  // ---- Zeichnen
  const scene = createCanvas(width, height) // Baum + Tiere, wird je nach Tageslicht eingefärbt
  const sg = scene.getContext('2d')

  function drawSprite(g, frame, x, y, f = 1, o = {}) {
    const { alpha = 1, sx = 1, sy = 1, rot = 0 } = o
    if (alpha <= 0.01) return
    const [fx, fy, fw, fh, ax, ay] = FRAMES[frame]
    g.save()
    g.globalAlpha = alpha
    g.translate(x, y)
    g.scale(f * sx, sy)
    if (rot) {
      g.translate(0, -fh / 2)
      g.rotate(rot)
      g.translate(0, fh / 2)
    }
    g.drawImage(sprites, fx, fy, fw, fh, -ax, -ay, fw, fh)
    g.restore()
  }

  // ---- Mutter
  const m = { x: 0, y: 0, f: 1, level: 'branch', side: 1 }
  // Auf dem schrägen Ast neigt sie sich mit: laufend ganz, sitzend nur ein wenig.
  const TILT = { walk1: 1, walk2: 1, walk3: 1, walk4: 1, front: 0.5, sleep: 0.8 }
  const tilt = (frame, f) => (m.level === 'branch' ? (TILT[frame] ?? 0.35) * f * Math.atan(slope(m.x)) : 0)
  const L = (frame, o = {}) => ({ frame, f: m.f, x: m.x, y: m.y, alpha: 1, sx: 1, sy: 1, rot: tilt(frame, o.f ?? m.f), w: 1, ...o })

  // Überblenden von a nach b (k: 0 → a, 1 → b). Bei je einem Bild gleichen sich Größe und Lage an, sodass die
  // Umrisse ineinander übergehen; b wird zuerst und schnell deckend gezeichnet, a darüber ausgeblendet.
  function blend(a, b, k) {
    if (a.length === 1 && b.length === 1) {
      const [la, lb] = [a[0], b[0]]
      const [, , wa, ha] = FRAMES[la.frame]
      const [, , wb, hb] = FRAMES[lb.frame]
      const w = lerp(wa * la.sx, wb * lb.sx, k)
      const h = lerp(ha * la.sy, hb * lb.sy, k)
      const shared = { x: lerp(la.x, lb.x, k), y: lerp(la.y, lb.y, k), rot: lerp(la.rot, lb.rot, k) }
      return [
        { ...lb, ...shared, sx: w / wb, sy: h / hb, alpha: lb.alpha * Math.min(1, k * 2), w: k },
        { ...la, ...shared, sx: w / wa, sy: h / ha, alpha: la.alpha * (1 - k), w: 1 - k },
      ]
    }
    return [
      ...b.map((l) => ({ ...l, alpha: l.alpha * Math.min(1, k * 2), w: (l.w ?? 1) * k })),
      ...a.map((l) => ({ ...l, alpha: l.alpha * (1 - k), w: (l.w ?? 1) * (1 - k) })),
    ]
  }
  // Ablauf [[bild, ms], …] abspielen, jedes Bild geht kurz aus dem vorigen über.
  function playScript(script, e, o = {}, fadeMs = 130) {
    let start = 0
    let i = 0
    while (i < script.length - 1 && e >= start + script[i][1]) start += script[i++][1]
    const cur = [L(script[i][0], o)]
    const k = (e - start) / fadeMs
    return i > 0 && k < 1 ? blend([L(script[i - 1][0], o)], cur, ease(k)) : cur
  }
  // Ruhepose mit kleinen Lebenszeichen: ab und zu läuft ein kurzer Ablauf (Blick zum Betrachter, Gähnen …).
  function idle(a, e, base, events, o = {}) {
    a.ev ??= { at: rand(1500, 4000) }
    if (!a.ev.script && e >= a.ev.at && events.length) {
      const script = [[base, 1], ...pick(events)(), [base, 1]]
      a.ev = { script, start: e, end: e + script.reduce((s, [, ms]) => s + ms, 0) }
    }
    if (a.ev.script && e >= a.ev.end) a.ev = { at: e + rand(3000, 8000) }
    if (a.ev.script) return playScript(a.ev.script, e - a.ev.start, o, 160)
    return [L(base, o)]
  }
  const breathe = (e, amount = 0.012) => ({ sy: 1 + Math.sin(e / 800) * amount })

  // ---- Ablaufsteuerung: Warteschlange aus [name, optionen]
  let act = null
  let queue = []
  let from = []
  let shown = []
  let leaving = false
  let exited = false
  const zs = [] // aufsteigende „z“ beim Schlafen

  function plan(...items) {
    queue = items.filter(Boolean)
    advance()
  }
  function advance() {
    if (!queue.length) return nextAction()
    const [name, o = {}] = queue.shift()
    from = shown
    act = { name, t0: now, ...o }
    START[name]?.(act)
  }
  function finish() {
    END[act.name]?.(act)
    advance()
  }

  // Wege planen: merkt sich die vorausgesagte Lage, damit Drehungen nur eingefügt werden, wo nötig.
  function route() {
    const b = { x: m.x, f: m.f, level: m.level, items: [] }
    b.face = (dir) => {
      if (dir !== b.f) {
        b.items.push(['turn', { dur: 950 }])
        b.f = dir
      }
      return b
    }
    b.walk = (tx) => {
      tx = Math.round(clamp(tx, ...range(b.level)))
      if (Math.abs(tx - b.x) < 1.5) return b
      b.face(Math.sign(tx - b.x))
      b.items.push(['walk', { tx }])
      b.x = tx
      return b
    }
    b.add = (name, o = {}) => {
      b.items.push([name, o])
      return b
    }
    // Zum Stamm gehen und sich daran festhalten (Seite je nachdem, wo sie gerade ist)
    b.toTrunk = () => {
      const side = b.x < TRUNK_X ? 1 : -1
      b.walk(side > 0 ? TRUNK_L - STAND_OFF : TRUNK_R + STAND_OFF).face(side)
      b.items.push(['mount', { side, y: b.level === 'ground' ? CLING_LOW : CLING_TOP, dur: 650 }])
      b.level = 'trunk'
      return b
    }
    b.offTrunk = (to) => {
      b.items.push(['climb', { ty: to === 'ground' ? CLING_LOW : CLING_TOP }], ['dismount', { to, dur: 600 }])
      b.level = to
      b.x = b.f > 0 ? TRUNK_L - STAND_OFF : TRUNK_R + STAND_OFF
      return b
    }
    return b
  }
  const MOVES = new Set(['walk', 'turn', 'mount', 'climb', 'dismount'])
  function go(b) {
    // Bewegung nur mit dem Baby auf dem Rücken: vorher warten, bis es zurück ist.
    if (joey.mode !== 'ride' && b.items.some(([n]) => MOVES.has(n))) b.items.unshift(['waitJoey', {}])
    plan(...b.items)
  }

  // Nachts sind Koalas munter (fressen, klettern), tagsüber schlafen sie fast nur.
  function nextAction() {
    const alt = sky.sun.alt
    const night = alt < -6
    const prev = act?.name
    const b = route()
    if (m.level === 'trunk') {
      // Am Stamm: rauf auf den Ast oder runter auf den Boden
      const down = m.y < (CLING_TOP + CLING_LOW) / 2 ? (night ? 0.35 : 0.15) : 0.8
      return go(b.offTrunk(Math.random() < down ? 'ground' : 'branch'))
    }
    if (m.level === 'ground') {
      const onGround = now - (m.since ?? now)
      const choice = weighted([
        ['walk', 2],
        ['sit', 2],
        ['scratch', 1],
        ['up', 0.5 + onGround / 15000],
      ])
      if (choice === 'up') {
        b.toTrunk()
        b.items.push(['climb', { ty: CLING_TOP }], ['dismount', { to: 'branch', dur: 600 }])
        return go(b)
      }
      return stationary(choice, b, night)
    }
    // Auf dem Ast
    const fed = leaves.filter((l) => l.amount > 0.35)
    const choice = weighted([
      ['sleep', prev === 'sleep' ? 0 : night ? 1 : 6],
      ['doze', night ? 0.8 : 2],
      ['sit', night ? 2 : 1.2],
      ['scratch', 0.9],
      ['yawn', night ? 0.5 : 0.9],
      ['stretch', 0.5],
      ['eat', fed.length && prev !== 'eat' ? (night ? 3.5 : 0.8) : 0],
      ['walk', night ? 2.5 : 0.8],
      ['trunk', night ? 0.6 : 0.5],
      ['ground', night ? 0.8 : 0.15],
    ])
    if (choice === 'eat') {
      const leaf = pick(fed)
      b.walk(leaf.eatX).face(leaf.f).add('eat', { leaf, script: eatScript() })
      return go(b)
    }
    if (choice === 'trunk') {
      b.toTrunk()
      b.items.push(['climb', { ty: rand(CLING_TOP + 20, CLING_LOW - 25) }], ['cling', { dur: night ? rand(6000, 14000) : rand(15000, 40000), sleepy: !night && Math.random() < 0.6 }])
      return go(b)
    }
    if (choice === 'ground') {
      b.toTrunk()
      b.offTrunk('ground')
      return go(b)
    }
    return stationary(choice, b, night)
  }

  // Ruhezustände: erst auf einen Ruheplatz gehen (nicht in die Lücke zwischen zwei Tasten).
  function stationary(choice, b, night) {
    const spots = SPOTS[b.level]
    if (choice === 'walk') {
      b.walk(pick(spots.filter((x) => Math.abs(x - b.x) > 30)) ?? spots[0])
      return go(b)
    }
    const near = spots.reduce((best, x) => (Math.abs(x - b.x) < Math.abs(best - b.x) ? x : best), spots[0])
    if (Math.abs(near - b.x) > 6) b.walk(near)
    switch (choice) {
      case 'sleep':
        // Lieber in der Astgabel schlafen
        if (b.level === 'branch' && Math.random() < 0.6) b.walk(FORK_X)
        b.add('sleep', { dur: night ? rand(15000, 40000) : rand(45000, 120000) })
        break
      case 'doze':
        b.add('doze', { dur: rand(8000, 18000) })
        break
      case 'sit':
        b.add('sit', { dur: rand(8000, 20000) })
        break
      case 'scratch': {
        const script = [['sit', 250]]
        for (let i = 0, n = 4 + Math.floor(rand(0, 5)); i < n; i++) script.push(['scratch1', 170], ['scratch2', 170])
        script.push(['sit', 400])
        b.add('script', { script })
        break
      }
      case 'yawn':
        b.add('script', { script: [['sit', 300], ['yawn', 1500], ['sit', 500]] })
        break
      case 'stretch':
        b.add('script', { script: [['sit', 300], ['stretch', 1600], ['sit', 500]] })
        break
    }
    return go(b)
  }

  function eatScript() {
    const script = [['sit', 300], ['reach', 700], ['bite', 450]]
    for (let i = 0, n = 5 + Math.floor(rand(0, 6)); i < n; i++) script.push(['chew', rand(300, 450)], ['bite', rand(250, 400)])
    script.push(['chew', 900], ['sit', 400])
    return script
  }

  // ---- Aktionen: Start, Ende und Ebenen für die verstrichene Zeit e
  const START = {
    mount(a) {
      m.level = 'trunk'
      m.side = a.side
      m.f = a.side
      m.x = a.side > 0 ? TRUNK_L + 1 : TRUNK_R - 1
      m.y = a.y
      a.blendMs = 550
    },
    dismount(a) {
      m.level = a.to
      m.since = now
      m.x = m.side > 0 ? TRUNK_L - STAND_OFF : TRUNK_R + STAND_OFF
      m.y = levelY(a.to, m.x)
      a.blendMs = 500
    },
    waitJoey() {
      joey.recall = true
    },
    startle(a) {
      a.blendMs = 120
    },
    jumpDown() {
      m.level = 'ground' // ab jetzt keine Neigung nach der Astkurve
    },
    script(a) {
      a.dur = a.script.reduce((sum, [, ms]) => sum + ms, 0)
    },
    eat(a) {
      a.dur = a.script.reduce((sum, [, ms]) => sum + ms, 0)
    },
  }
  const END = {
    turn() {
      m.f = -m.f
    },
  }

  const ACTIONS = {
    walk(a, e, dt) {
      const step = 0.018 * dt // Koalas sind gemächlich
      const dir = Math.sign(a.tx - m.x) || m.f
      m.x += dir * step
      if (m.level === 'branch') m.y = pathY(clamp(m.x, ...BRANCH))
      if ((dir > 0 && m.x >= a.tx) || (dir < 0 && m.x <= a.tx)) {
        m.x = a.tx
        m.y = levelY(m.level, m.x)
        a.done = true
      }
      a.phase = (a.phase ?? 0) + step / 5
      return [L(WALK[Math.floor(a.phase) % WALK.length])]
    },

    // Umdrehen über die Vorderansicht: Seite → von vorn → andere Seite
    turn(a, e) {
      const k = clamp(e / a.dur, 0, 1)
      if (k < 0.5) return blend([L('walk2')], [L('front')], ease(k * 2))
      return blend([L('front')], [L('walk2', { f: -m.f })], ease(k * 2 - 1))
    },

    sit: (a, e) =>
      idle(a, e, 'sit', [
        () => [['look', rand(1500, 3200)]],
        () => [['look', 800], ['blink', 160], ['look', 1000]],
        () => [['yawn', 1400]],
      ], breathe(e)),

    doze: (a, e) => idle(a, e, 'doze', [() => [['sit', rand(500, 900)]]], breathe(e, 0.02)), // nickt ein, schreckt kurz hoch

    sleep(a, e) {
      if (e - (a.lastZ ?? -1e9) > 1400) {
        a.lastZ = e
        zs.push({ x: m.x + m.f * 10, y: m.y - 22, age: 0 })
      }
      return [L('sleep', breathe(e, 0.035))]
    },

    script: (a, e) => playScript(a.script, e),

    eat(a, e, dt) {
      const out = playScript(a.script, e)
      if (out[0].frame === 'chew' || out[0].frame === 'bite') a.leaf.amount = Math.max(0, a.leaf.amount - dt / 30000)
      return out
    },

    startle: (a, e) => [L('startle', { y: m.y - 2 * Math.sin(Math.PI * Math.min(1, e / 300)) })],

    waitJoey(a) {
      if (joey.mode === 'ride') a.done = true
      return [L('sit')]
    },

    mount: () => [L('cling')],
    dismount: () => [L('walk2')],

    climb(a, e, dt) {
      const dir = Math.sign(a.ty - m.y)
      const step = 0.013 * dt
      m.y += dir * step
      if ((dir > 0 && m.y >= a.ty) || (dir <= 0 && m.y <= a.ty)) {
        m.y = a.ty
        a.done = true
      }
      a.phase = (a.phase ?? 0) + step / 6
      const k = a.phase % CLIMB.length
      const i = Math.floor(k)
      const seq = dir < 0 ? CLIMB : [...CLIMB].reverse()
      return blend([L(seq[i])], [L(seq[(i + 1) % seq.length])], ease(k - i))
    },

    cling: (a, e) => idle(a, e, a.sleepy ? 'clingSleep' : 'cling', a.sleepy ? [] : [() => [['clingLook', rand(1500, 3500)]]]),

    // ---- Abgang: vom Baum springen und davongaloppieren
    jumpDown(a, e) {
      const k = clamp(e / a.dur, 0, 1)
      m.x = lerp(a.x0, a.x1, k)
      m.y = (1 - k) ** 2 * a.y0 + 2 * k * (1 - k) * (Math.min(a.y0, a.y1) - 14) + k * k * a.y1
      if (k >= 1) a.done = true
      return [L('leap', { rot: (k - 0.5) * 0.4 })]
    },
    land: () => [L('land')],
    gallop(a, e, dt) {
      const speed = Math.min(0.14, 0.05 + e * 0.00025)
      m.x += m.f * speed * dt
      if (m.x < -45 || m.x > width + 45) {
        exited = true
        a.done = true
      }
      a.phase = (a.phase ?? 0) + (speed * dt) / 8
      return [L(RUN[Math.floor(a.phase) % RUN.length])]
    },
  }
  const STATIONARY = new Set(['sit', 'doze', 'sleep', 'eat', 'script', 'cling'])

  // ---- Baby
  const joey = { mode: 'ride', x: 0, y: 0, f: 1, kind: 'ride', recall: false, offAt: 0, act: null }

  // Haltepunkt an der Mutter, gewichtet über ihre gerade gezeichneten Ebenen (fließend beim Überblenden).
  function joeyAnchor() {
    let x = 0
    let y = 0
    let sum = 0
    let best = null
    for (const l of shown) {
      const at = JOEY_AT[l.frame]
      if (!at) continue
      const w = l.w ?? 1
      x += (l.x + at[1] * l.f * l.sx) * w
      y += (l.y + at[2] * l.sy) * w
      sum += w
      if (!best || w > best.w) best = { w, kind: at[0], f: l.f }
    }
    if (!sum) return null
    return { x: x / sum, y: y / sum, kind: best.kind, f: best.f }
  }

  function updateJoey(dt) {
    const anchor = joeyAnchor()
    if (joey.mode === 'ride') {
      if (!anchor) return
      // Weich nachführen: kein Zucken, wenn die Mutter zwischen ähnlichen Bildern wechselt
      const k = joey.snap ? 1 : 1 - Math.exp(-dt / 70)
      joey.snap = false
      joey.x = lerp(joey.x, anchor.x, k)
      joey.y = lerp(joey.y, anchor.y, k)
      joey.f = anchor.f
      joey.kind = anchor.kind
      maybeHopOff()
      return
    }
    if (joey.mode === 'hop') {
      const k = clamp((now - joey.t0) / joey.dur, 0, 1)
      const target = joey.toMother ? (anchor ?? joey.target) : joey.target
      joey.x = lerp(joey.sx, target.x, ease(k))
      joey.y = lerp(joey.sy, target.y, ease(k)) - Math.sin(Math.PI * k) * 9
      if (k >= 1) {
        if (joey.toMother) {
          Object.assign(joey, { mode: 'ride', recall: false, snap: true })
        } else {
          Object.assign(joey, { mode: 'free', act: { name: 'sit', t0: now, dur: rand(1500, 4000) } })
        }
      }
      return
    }
    // Frei unterwegs auf Ast oder Boden neben der Mutter
    if (joey.recall || leaving) {
      const tx = anchor ? anchor.x : m.x
      if (Math.abs(tx - joey.x) < 8 || leaving) return hopOn(leaving ? 300 : 450)
      joey.act = { name: 'walk', tx, t0: now }
    }
    const a = joey.act
    if (a.name === 'walk') {
      const dir = Math.sign(a.tx - joey.x)
      joey.f = dir || joey.f
      joey.x += dir * 0.022 * dt
      joey.y = levelY(m.level, joey.x)
      a.phase = (a.phase ?? 0) + (0.022 * dt) / 4
      if ((dir > 0 && joey.x >= a.tx) || (dir <= 0 && joey.x <= a.tx)) {
        joey.x = a.tx
        joey.act = { name: 'sit', t0: now, dur: rand(2000, 5000) }
      }
    } else if (now - a.t0 >= a.dur) {
      // Nächstes: in der Nähe der Mutter herumtapsen, sitzen oder neben ihr einschlafen
      const [lo, hi] = range(m.level)
      const asleep = act.name === 'sleep'
      const next = weighted([['walk', asleep ? 0.6 : 2], ['sit', 1.5], ['sleep', asleep ? 2.5 : 0.2]])
      if (next === 'walk') {
        joey.act = { name: 'walk', tx: clamp(m.x + rand(-40, 40), lo, hi), t0: now }
      } else {
        joey.act = { name: next, t0: now, dur: next === 'sleep' ? rand(12000, 35000) : rand(2000, 6000) }
      }
    }
  }

  function maybeHopOff() {
    if (leaving || !STATIONARY.has(act.name) || m.level === 'trunk') return
    if (!act.joeyChecked) {
      act.joeyChecked = true
      const left = (act.dur ?? 0) - (now - act.t0)
      if (left > 9000 && Math.random() < 0.55) joey.offAt = now + rand(1000, 3000)
      else joey.offAt = 0
    }
    if (!joey.offAt || now < joey.offAt) return
    joey.offAt = 0
    const [lo, hi] = range(m.level)
    const tx = clamp(m.x - m.f * rand(16, 30), lo, hi)
    const target = { x: tx, y: levelY(m.level, tx) }
    Object.assign(joey, { mode: 'hop', toMother: false, sx: joey.x, sy: joey.y, target, t0: now, dur: 450 })
    joey.f = Math.sign(target.x - joey.x) || joey.f
  }

  function hopOn(dur) {
    Object.assign(joey, { mode: 'hop', toMother: true, sx: joey.x, sy: joey.y, target: { x: m.x, y: m.y - 20 }, t0: now, dur })
  }

  function joeyLayer() {
    if (joey.mode === 'ride') {
      const frame = joey.kind === 'cling' ? 'jCling' : 'jRide'
      return { frame, x: joey.x, y: joey.y, f: joey.f, behind: joey.kind !== 'ride' }
    }
    if (joey.mode === 'hop') return { frame: 'jWalk1', x: joey.x, y: joey.y, f: joey.f }
    const a = joey.act
    if (a.name === 'walk') return { frame: Math.floor(a.phase ?? 0) % 2 ? 'jWalk2' : 'jWalk1', x: joey.x, y: joey.y, f: joey.f }
    return { frame: a.name === 'sleep' ? 'jSleep' : 'jSit', x: joey.x, y: joey.y, f: joey.f }
  }

  // ---- Eukalyptusblätter an den Astenden: werden gefressen und wachsen langsam nach
  const leaves = [
    { x: 36, y: pathY(40) + 3, eatX: 56, f: -1, amount: 1 },
    { x: 232, y: pathY(226) + 3, eatX: 212, f: 1, amount: 1 },
  ]
  function drawLeaves(dt) {
    for (const l of leaves) {
      l.amount = Math.min(1, l.amount + dt / 240000) // in ~4 Minuten wieder voll
      const s = 0.3 + 0.7 * l.amount
      drawSprite(sg, 'leaf1', l.x, l.y, l.f, { sx: s, sy: s })
    }
  }

  // ---- Vogel: landet tagsüber ab und zu neben der schlafenden Koala-Mutter und weckt sie
  const bird = { mode: 'none', next: rand(30000, 70000) }
  function updateBird(dt) {
    if (bird.mode === 'none') {
      const calm = ['sleep', 'doze', 'sit'].includes(act.name) && m.level === 'branch'
      if (now < bird.next || !calm || leaving || sky.sun.alt < -3) return
      const fromRight = m.x < width / 2
      const tx = clamp(m.x + (fromRight ? 1 : -1) * rand(24, 32), ...BRANCH)
      Object.assign(bird, { mode: 'in', t0: now, sx: fromRight ? width + 15 : -15, sy: rand(5, 25), tx, ty: pathY(tx), f: fromRight ? -1 : 1 })
      return
    }
    const e = now - bird.t0
    if (bird.mode === 'in') {
      const k = clamp(e / 2200, 0, 1)
      bird.x = lerp(bird.sx, bird.tx, ease(k))
      bird.y = lerp(bird.sy, bird.ty, k * k) - Math.sin(Math.PI * k) * 6
      if (k >= 1) Object.assign(bird, { mode: 'sit', t0: now, f: Math.sign(m.x - bird.x) || bird.f, dur: rand(2500, 4500) })
    } else if (bird.mode === 'sit') {
      if (leaving || e >= bird.dur) {
        // Die Mutter schreckt hoch, der Vogel fliegt davon
        if (!leaving && ['sleep', 'doze'].includes(act.name)) plan(['startle', { dur: 1100 }], ['sit', { dur: rand(5000, 9000) }])
        Object.assign(bird, { mode: 'out', t0: now, sx: bird.x, sy: bird.y, tx: bird.x < width / 2 ? -20 : width + 20, f: bird.x < width / 2 ? -1 : 1 })
      }
    } else if (bird.mode === 'out') {
      const k = clamp(e / 1800, 0, 1)
      bird.x = lerp(bird.sx, bird.tx, k)
      bird.y = bird.sy - 50 * k * (2 - k)
      if (k >= 1) Object.assign(bird, { mode: 'none', next: now + rand(150000, 360000) })
    }
  }
  function drawBird() {
    if (bird.mode === 'none') return
    if (bird.mode === 'sit') {
      const hop = Math.abs(Math.sin((now - bird.t0) / 260)) < 0.15 ? -1 : 0 // nickt und hüpft ein wenig
      return drawSprite(sg, 'bird', bird.x, bird.y + hop, bird.f)
    }
    drawSprite(sg, Math.floor(now / 110) % 2 ? 'birdFly1' : 'birdFly2', bird.x, bird.y, bird.f)
  }

  // ---- Himmel nach Uhrzeit
  const sky = { at: -1e9, sun: { alt: 0, az: 180 }, moon: { alt: -10, az: 0, phase: 0 }, light: 1, warm: 0, stars: 0 }
  const skyBg = createCanvas(width, height)
  const hills = createCanvas(width, height)
  const HORIZON = 150
  const stars = Array.from({ length: 46 }, () => ({ x: rand(0, width), y: rand(0, 135), s: rand(0.8, 1.6), p: rand(0, TAU) }))
  const clouds = Array.from({ length: 4 }, (_, i) => ({ x: (i / 4) * width + rand(0, 40), y: rand(8, 75), s: rand(0.7, 1.15), v: rand(0.0012, 0.003) }))
  // Blick nach Süden: Osten links, Westen rechts. Vormittags links vom Stamm, nachmittags rechts davon –
  // zu Mittag wechselt die Sonne hinter dem Stamm die Seite, statt lange dahinter zu verschwinden.
  const azToX = (az) => (az < 180 ? lerp(-20, 112, (az - 60) / 120) : lerp(160, width + 20, (az - 180) / 120))
  const altToY = (alt) => Math.max(14, HORIZON - (alt / 35) * (HORIZON - 16))

  function updateSky() {
    if (now - sky.at < 15000) return
    sky.at = now
    const d = date()
    sky.sun = sunPosition(d)
    sky.moon = moonPosition(d)
    const alt = sky.sun.alt
    sky.light = clamp((alt + 8) / 16, 0, 1)
    sky.warm = clamp(1 - Math.abs(alt - 1) / 7, 0, 1)
    sky.stars = clamp((-alt - 4) / 8, 0, 1)
    const [top, bottom] = skyColors(alt)
    const g = skyBg.getContext('2d')
    const grad = g.createLinearGradient(0, 0, 0, HORIZON)
    grad.addColorStop(0, rgb(top))
    grad.addColorStop(1, rgb(bottom))
    g.fillStyle = grad
    g.fillRect(0, 0, width, height)
    // Hügel am Horizont, nachts dunkel, in der Dämmerung warm
    const h = hills.getContext('2d')
    h.clearRect(0, 0, width, height)
    const shade = (c) => mix(mix(c, [18, 26, 48], 1 - sky.light), [190, 110, 80], sky.warm * 0.25)
    const ridge = (base, a1, f1, a2, f2, c) => {
      h.fillStyle = rgb(shade(c))
      h.beginPath()
      h.moveTo(0, height)
      for (let x = 0; x <= width; x += 4) h.lineTo(x, base + a1 * Math.sin(x / f1) + a2 * Math.sin(x / f2 + 1))
      h.lineTo(width, height)
      h.fill()
    }
    ridge(138, 6, 37, 3, 13, [128, 170, 118])
    ridge(152, 5, 29, 2, 11, [98, 148, 90])
  }

  function drawMoon(g) {
    const { alt, az, phase } = sky.moon
    if (alt < -3) return
    const x = azToX(az)
    const y = altToY(alt)
    const r = 6
    const lit = (1 - Math.cos(phase * TAU)) / 2 // beleuchteter Anteil
    if (lit < 0.03) return // Neumond
    const c = createCanvas(16, 16)
    const mg = c.getContext('2d')
    mg.fillStyle = '#fef9c3'
    mg.beginPath()
    mg.arc(8, 8, r, 0, TAU)
    mg.fill()
    // Schattenseite: zunehmend → rechts hell, abnehmend → links hell
    const waxing = phase < 0.5
    mg.globalCompositeOperation = 'destination-out'
    mg.beginPath()
    mg.arc(8, 8, r + 0.5, waxing ? Math.PI / 2 : -Math.PI / 2, waxing ? (3 * Math.PI) / 2 : Math.PI / 2)
    mg.fill()
    mg.globalCompositeOperation = 'source-over'
    mg.fillStyle = lit > 0.5 ? '#fef9c3' : 'rgba(0,0,0,1)'
    if (lit > 0.5) {
      mg.beginPath()
      mg.ellipse(8, 8, r * (2 * lit - 1), r, 0, 0, TAU)
      mg.fill()
    } else {
      mg.globalCompositeOperation = 'destination-out'
      mg.beginPath()
      mg.ellipse(8, 8, r * (1 - 2 * lit), r, 0, 0, TAU)
      mg.fill()
      mg.globalCompositeOperation = 'source-over'
    }
    g.save()
    g.globalAlpha = clamp(0.35 + sky.stars, 0.35, 1)
    g.shadowColor = 'rgba(254,249,195,0.6)'
    g.shadowBlur = 6 * sky.stars
    g.drawImage(c, x - 8, y - 8)
    g.restore()
  }

  function drawSun(g) {
    const { alt, az } = sky.sun
    if (alt < -2) return
    const x = azToX(az)
    const y = altToY(alt)
    const low = clamp(1 - alt / 12, 0, 1) // tief stehend: größer, oranger
    const core = mix([255, 236, 140], [255, 140, 60], low)
    const glow = g.createRadialGradient(x, y, 2, x, y, 20)
    glow.addColorStop(0, rgb(core, 0.6))
    glow.addColorStop(1, rgb(core, 0))
    g.fillStyle = glow
    g.fillRect(x - 20, y - 20, 40, 40)
    g.fillStyle = rgb(core)
    g.beginPath()
    g.arc(x, y, 7 + low * 2, 0, TAU)
    g.fill()
  }

  function drawClouds(g, dt) {
    const base = mix(mix([255, 255, 255], [255, 186, 160], sky.warm), [70, 80, 120], 1 - sky.light)
    const a = lerp(0.35, 0.92, sky.light)
    g.fillStyle = rgb(base, a)
    for (const c of clouds) {
      c.x += c.v * dt
      if (c.x > width + 30) c.x = -30
      g.beginPath()
      for (const [dx, dy, r] of [[0, 0, 6], [8, -4, 8], [17, 0, 6.5], [8, 3, 6.5], [-6, 2, 4.5], [23, 3, 4.5]]) {
        g.moveTo(c.x + dx * c.s + r * c.s, c.y + dy * c.s)
        g.arc(c.x + dx * c.s, c.y + dy * c.s, r * c.s, 0, TAU)
      }
      g.fill()
    }
  }

  // Sternschnuppe (nur bei dunklem Himmel)
  let meteor = null
  let nextMeteor = rand(20000, 60000)
  function drawMeteor(g, dt) {
    if (!meteor && now >= nextMeteor && sky.stars > 0.6) {
      const dir = Math.random() < 0.5 ? 1 : -1
      const angle = rand(0.3, 0.6)
      meteor = { age: 0, dur: rand(650, 950), x: dir > 0 ? rand(10, 140) : rand(130, 260), y: rand(5, 50), vx: Math.cos(angle) * dir, vy: Math.sin(angle), travel: rand(40, 60) }
    }
    if (!meteor) return
    meteor.age += dt
    const k = meteor.age / meteor.dur
    if (k >= 1) {
      meteor = null
      nextMeteor = now + rand(40000, 90000)
      return
    }
    const hx = meteor.x + meteor.vx * meteor.travel * k
    const hy = meteor.y + meteor.vy * meteor.travel * k
    const tail = 16 * Math.min(1, k * 3)
    const grad = g.createLinearGradient(hx - meteor.vx * tail, hy - meteor.vy * tail, hx, hy)
    grad.addColorStop(0, 'rgba(255,255,255,0)')
    grad.addColorStop(1, `rgba(255,250,220,${Math.sin(Math.PI * k) ** 0.5})`)
    g.strokeStyle = grad
    g.lineWidth = 1.5
    g.lineCap = 'round'
    g.beginPath()
    g.moveTo(hx - meteor.vx * tail, hy - meteor.vy * tail)
    g.lineTo(hx, hy)
    g.stroke()
  }

  // Der Himmel ändert sich langsam: nur 5-mal pro Sekunde neu malen (bei einer Sternschnuppe jedes Bild),
  // sonst schickt jede Taste in jedem Bild ein neues Bild über USB.
  const skyLayer = createCanvas(width, height)
  const kg = skyLayer.getContext('2d')
  let skyDrawnAt = -1e9
  function drawSky() {
    if (now - skyDrawnAt >= 200 || meteor || (sky.stars > 0.6 && now >= nextMeteor)) {
      const dt = Math.min(now - skyDrawnAt, 500)
      skyDrawnAt = now
      kg.drawImage(skyBg, 0, 0)
      if (sky.stars > 0) {
        for (const s of stars) {
          kg.fillStyle = `rgba(255,255,240,${sky.stars * (0.55 + 0.45 * Math.sin(now / 700 + s.p))})`
          kg.fillRect(s.x, s.y, s.s, s.s)
        }
        drawMeteor(kg, dt)
      }
      drawMoon(kg)
      drawSun(kg)
      drawClouds(kg, dt)
      kg.drawImage(hills, 0, 0)
    }
    ctx.drawImage(skyLayer, 0, 0)
  }

  // Baum und Tiere im Licht der Tageszeit: nachts bläulich dunkel, in der Dämmerung warm.
  function tintScene() {
    sg.save()
    sg.globalCompositeOperation = 'source-atop'
    sg.fillStyle = `rgba(20,30,80,${0.38 * (1 - sky.light)})`
    sg.fillRect(0, 0, width, height)
    if (sky.warm > 0) {
      sg.fillStyle = `rgba(255,130,60,${0.16 * sky.warm})`
      sg.fillRect(0, 0, width, height)
    }
    sg.restore()
  }

  // ---- Auftritt: sitzt auf einem Ast
  m.x = pick(SPOTS.branch)
  m.y = pathY(m.x)
  m.f = Math.random() < 0.5 ? 1 : -1
  updateSky()
  plan(['sit', { dur: rand(3000, 6000) }])

  const draw = (t) => {
    const dt = Math.min(t - tick, 500)
    tick = t
    now = t
    updateSky()
    if (!exited && (act.done || (act.dur != null && now - act.t0 >= act.dur))) finish()
    const e = now - act.t0
    let layers = exited ? [] : ACTIONS[act.name](act, e, dt)
    const bm = act.blendMs ?? BLEND_MS
    if (!exited && e < bm) layers = blend(from, layers, ease(e / bm))
    shown = layers
    if (!exited) updateJoey(dt)
    updateBird(dt)

    if (leaving) ctx.clearRect(0, 0, width, height)
    else drawSky()
    sg.clearRect(0, 0, width, height)
    if (!leaving) {
      sg.drawImage(tree, 0, 0, width, height)
      drawLeaves(dt)
    }
    drawBird()
    const j = exited ? null : joeyLayer()
    if (j?.behind) drawSprite(sg, j.frame === 'jCling' ? 'jCling' : 'jRide', j.x, j.y, j.f)
    for (const l of layers) drawSprite(sg, l.frame, l.x, l.y, l.f, l)
    if (j && !j.behind) drawSprite(sg, j.frame, j.x, j.y, j.f)
    if (!leaving) tintScene() // beim Abgang über den Tasten in voller Helligkeit
    ctx.drawImage(scene, 0, 0)

    ctx.fillStyle = '#e0e7ff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (let i = zs.length - 1; i >= 0; i--) {
      const z = zs[i]
      z.age += dt
      const k = z.age / 2800
      if (k >= 1 || leaving) {
        zs.splice(i, 1)
        continue
      }
      ctx.globalAlpha = 1 - k
      ctx.font = `bold ${Math.round(7 + k * 7)}px ${FONT}`
      ctx.fillText('z', z.x + Math.sin(z.age / 420) * 3 + k * 7 * m.f, z.y - k * 26)
    }
    ctx.globalAlpha = 1
  }

  // Tastendruck: Hintergrund weg, die Mutter springt (mit dem Baby auf dem Rücken) vom Baum und galoppiert davon.
  draw.leave = () => {
    if (leaving) return
    leaving = true
    if (act.name === 'turn' && now - act.t0 > act.dur / 2) m.f = -m.f
    if (joey.mode === 'free') hopOn(300)
    if (m.level === 'ground') return plan(['gallop', { blendMs: 250 }])
    const y0 = m.level === 'trunk' ? m.y - 10 : m.y
    const x1 = clamp(m.x + m.f * 34, 10, width - 10)
    plan(['jumpDown', { x0: m.x, y0, x1, y1: GROUND_Y, dur: 650, blendMs: 150 }], ['land', { dur: 200 }], ['gallop', {}])
  }
  draw.done = () => exited

  // Für Tests
  draw.state = () => ({ act: act.name, m, joey, bird, sky, leaves })
  return draw
}
