// Bildschirmschoner „winter“: verschneite Weihnachtslandschaft mit Alpendorf über alle 6 Tasten – und es schneit.
// Himmel, Lichter und Leben im Dorf folgen der echten Uhrzeit in Wien; dazu Krampus und Nikolo (5./6. Dezember),
// das Christkind (24. Dezember) und Feuerwerk zu Silvester.
//
// Eigenständig: teilt bewusst keinen Code mit den anderen Effekten. Grafiken: lib/assets/winter-land.png
// (Landschaft), winter-windows.png (Fenstermaske) und winter.png (Figuren), KI-generiert über OpenRouter
// (openai/gpt-image-2.6-sunburst) und auf Tastengröße verkleinert.
//
// Schnittstelle wie alle Effekte: winter(ctx, layout, options) liefert draw(t) mit draw.leave() und draw.done().
// options.date(): aktuelle Zeit (für Tests); sonst die echte Uhr bzw. WINTER_TIME (ISO-Zeit, läuft ab dort weiter).

import fs from 'node:fs'
import { createCanvas, Image } from '@napi-rs/canvas'

const TAU = Math.PI * 2
const RAD = Math.PI / 180
const rand = (min, max) => min + Math.random() * (max - min)
const pick = (list) => list[Math.floor(Math.random() * list.length)]
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const lerp = (a, b, k) => a + (b - a) * k
const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2)
const mix = (c1, c2, k) => c1.map((v, i) => Math.round(lerp(v, c2[i], k)))
const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`

function loadImage(name) {
  const img = new Image()
  img.src = fs.readFileSync(new URL(`./assets/${name}`, import.meta.url))
  return img
}

/** Punkt auf einer Linie aus [x, y]-Punkten (x aufsteigend). */
function along(points, x) {
  if (x <= points[0][0]) return points[0][1]
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i][0]) {
      const [x0, y0] = points[i - 1]
      const [x1, y1] = points[i]
      return lerp(y0, y1, (x - x0) / (x1 - x0))
    }
  }
  return points.at(-1)[1]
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
  return { ...horizontal(sunLongitude(date) + phase * TAU, date), phase }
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

export function winter(ctx, { width, height }, options = {}) {
  let last = 0
  let now = 0
  const startReal = process.env.WINTER_TIME ? Date.parse(process.env.WINTER_TIME) : NaN
  const date = options.date ?? (() => (Number.isNaN(startReal) ? new Date() : new Date(startReal + now)))

  // ---- Bühne (Tafel 272 × 176 px; Werte von art/winter/build.py, das die Gebäude passend zu den Tasten aufstellt)
  const ROAD_Y = 141 // Dorfstraße (Füße)
  const POND = { cx: 41, cy: 160, rx: 27, ry: 3 } // Bahn der Eisläuferin auf dem Teich
  const HILL = [[178,  162.2],  [184,  159.2],  [190,  156.1],  [196,  151.6],  [202,  148.3],  [208,  144.5],  [214,  141.1],  [220,  138.0],  [226,  135.4],  [232,  133.0],  [238,  131.3],  [244,  129.9],  [250,  129.1],  [256,  128.6],  [262,  128.6],  [268,  129.1]] // Rodelhang
  const CHIMNEYS = [[33.8,  103.0],  [126.7,  105.1],  [213.2,  103.1],  [236.3,  106.0]]
  const EAVES = [[22,  118],  [37,  118],  [101,  119],  [133,  119],  [193,  118],  [221,  118],  [226,  120],  [237,  120]] // Dachkanten: da rutscht Schnee ab
  const SNOWMAN = { x: 134, y: 160 }
  const TREE_STAR = [61.5,  102]
  const HORIZON = 46 // Sonne und Mond gehen hinter den Alpen auf und unter

  const land = loadImage('winter-land.png')
  const windowMask = loadImage('winter-windows.png')
  const sprites = loadImage('winter.png')
  const FRAMES = {
    fox1: [0, 0, 23, 16, 11.5, 16],
    fox2: [24, 0, 23, 16, 11.5, 16],
    fox3: [48, 0, 23, 16, 11.5, 16],
    fox4: [72, 0, 23, 16, 11.5, 16],
    foxSit: [96, 0, 16, 19, 8.0, 19],
    foxSniff: [113, 0, 20, 16, 10.0, 16],
    sled: [134, 0, 18, 15, 9.0, 15],
    pull1: [153, 0, 20, 15, 10.0, 15],
    pull2: [174, 0, 17, 15, 8.5, 15],
    skate1: [192, 0, 14, 17, 7.0, 17],
    skate2: [207, 0, 18, 17, 9.0, 17],
    push: [226, 0, 18, 16, 9.0, 16],
    sleigh1: [245, 0, 31, 17, 15.5, 17],
    sleigh2: [277, 0, 31, 17, 15.5, 17],
    sleigh3: [309, 0, 31, 17, 15.5, 17],
    snow1: [341, 0, 10, 10, 5.0, 10],
    snow2: [352, 0, 10, 15, 5.0, 15],
    snow3: [363, 0, 15, 20, 7.5, 20],
    krampus1: [379, 0, 13, 17, 6.5, 17],
    krampus2: [393, 0, 13, 17, 6.5, 17],
    nikolo1: [407, 0, 12, 17, 6.0, 17],
    nikolo2: [420, 0, 12, 17, 6.0, 17],
    angel1: [433, 0, 19, 17, 9.5, 8.5],
    angel2: [453, 0, 20, 17, 10.0, 8.5],
  }
  // Fenster [x, y, b, h] aus der Fenstermaske; die Kapelle hat eigene Zeiten
  const WINDOWS = [[23,  126,  5,  6],  [31,  126,  5,  6],  [106,  124,  6,  7],  [114,  124,  6,  7],  [122,  124,  6,  7],  [144,  125,  4,  6],  [150,  114,  3,  4],  [155,  125,  4,  6],  [200,  127,  5,  5],  [209,  127,  6,  5],  [233,  127,  5,  5]]
  const BULBS = [[58.2,  112.3],  [64.1,  112.4],  [56.3,  119.6],  [61.1,  119.6],  [66.0,  119.6],  [61.1,  126.7],  [54.8,  127.1],  [67.5,  127.1],  [56.2,  132.8],  [66.1,  132.8]]

  function drawSprite(g, frame, x, y, f = 1, o = {}) {
    const { alpha = 1, rot = 0 } = o
    if (alpha <= 0.01) return
    const [fx, fy, fw, fh, ax, ay] = FRAMES[frame]
    g.save()
    g.globalAlpha = alpha
    g.translate(x, y)
    if (rot) g.rotate(rot)
    g.scale(f, 1)
    g.drawImage(sprites, fx, fy, fw, fh, -ax, -ay, fw, fh)
    g.restore()
  }

  // ---- Zeit, Kalender, Licht
  const env = { sun: { alt: 0, az: 180 }, moon: { alt: -10, az: 0, phase: 0 }, light: 1, warm: 0, dark: 0, at: -1e9 }
  function updateEnv() {
    if (now - env.at < 10000) return
    env.at = now
    const d = date()
    env.date = d
    env.sun = sunPosition(d)
    env.moon = moonPosition(d)
    const alt = env.sun.alt
    env.light = clamp((alt + 8) / 16, 0, 1)
    env.warm = clamp(1 - Math.abs(alt - 1) / 7, 0, 1)
    env.dark = clamp((-alt - 4) / 8, 0, 1)
    const month = d.getMonth()
    const day = d.getDate()
    const hour = d.getHours() + d.getMinutes() / 60
    env.hour = hour
    env.advent = month === 11 || (month === 0 && day <= 6)
    env.krampus = month === 11 && ((day === 5 && hour >= 16) || (day === 6 && hour < 1))
    env.nikolo = month === 11 && ((day === 5 && hour >= 16 && hour < 21) || (day === 6 && hour >= 8 && hour < 19))
    env.christkind = month === 11 && ((day === 24 && hour >= 14 && alt < 1) || (day === 25 && hour < 1))
    env.silvester = (month === 11 && day === 31 && hour >= 18) || (month === 0 && day === 1 && hour < 1)
    env.midnight = (month === 11 && day === 31 && hour >= 23.9) || (month === 0 && day === 1 && hour < 0.35)
    paintSky()
  }

  // ---- Wetter: wechselt zwischen klar, leichtem Rieseln, Schneefall und dichtem Treiben
  const WEATHER = [0, 0.25, 0.55, 1]
  const weather = { level: 0.55, target: 0.55, until: rand(60000, 180000), wind: 0, base: 0, gust: null }
  function updateWeather(dt) {
    if (now >= weather.until) {
      // eher schneien als klar – es soll ja ein Schneebild sein
      weather.target = pick([0, 0.25, 0.25, 0.55, 0.55, 0.55, 1, 1])
      weather.until = now + rand(60000, 240000)
      weather.base = (weather.target * rand(-0.6, 1)) * 0.012 // Grundwind, bei dichtem Schnee stärker
    }
    weather.level += clamp(weather.target - weather.level, -dt / 25000, dt / 25000)
    if (!weather.gust && Math.random() < dt / 9000) weather.gust = { t0: now, dur: rand(1500, 4000), amp: rand(-1, 1) * 0.02 * (0.3 + weather.level) }
    let gust = 0
    if (weather.gust) {
      const k = (now - weather.gust.t0) / weather.gust.dur
      if (k >= 1) weather.gust = null
      else gust = Math.sin(Math.PI * k) * weather.gust.amp
    }
    weather.wind = weather.base + gust
  }

  // ---- Schneeflocken in drei Tiefen
  const LAYERS = [
    { max: 100, size: [0.9, 1.2], vy: [0.006, 0.01], alpha: 0.6, windK: 0.5, sway: 0.004 },
    { max: 65, size: [1.4, 1.9], vy: [0.012, 0.018], alpha: 0.85, windK: 0.8, sway: 0.006 },
    { max: 36, size: [2.2, 3.0], vy: [0.022, 0.032], alpha: 1, windK: 1.2, sway: 0.008 },
  ]
  const flakes = []
  function spawnFlake(layer, anywhere) {
    const L = LAYERS[layer]
    const upwind = weather.wind > 0.004 ? -6 : weather.wind < -0.004 ? width + 6 : null
    const sideways = upwind !== null && Math.random() < 0.35
    flakes.push({
      layer,
      x: sideways ? upwind : rand(-10, width + 10),
      y: anywhere ? rand(-5, height) : sideways ? rand(0, height * 0.6) : rand(-8, -2),
      r: rand(...L.size),
      vy: rand(...L.vy),
      p: rand(0, TAU),
      fade: 1,
      // weiter hinten verschwinden Flocken schon irgendwo in der Landschaft
      end: layer === 0 ? rand(60, 150) : layer === 1 ? rand(110, 176) : height + 5,
    })
  }
  function updateFlakes(dt) {
    const counts = [0, 0, 0]
    for (const f of flakes) counts[f.layer]++
    if (!leaving) {
      LAYERS.forEach((L, i) => {
        const target = Math.round(L.max * weather.level)
        if (counts[i] < target && Math.random() < (dt / 1000) * L.max * 0.8) spawnFlake(i, false)
      })
    }
    for (let i = flakes.length - 1; i >= 0; i--) {
      const f = flakes[i]
      const L = LAYERS[f.layer]
      f.x += (weather.wind * L.windK + Math.sin(now / 900 + f.p) * L.sway) * dt
      f.y += f.vy * dt
      if (leaving) f.fade -= dt / rand(900, 1600) // über den Tasten schmelzen sie weg
      const xi = clamp(Math.round(f.x), 0, width - 1)
      const landed = f.layer === 2 && f.y >= height - drift[xi] - 0.5
      if (landed && !leaving) addSnow(xi, f.r)
      if (landed || f.y > f.end || f.x < -20 || f.x > width + 20 || f.fade <= 0) flakes.splice(i, 1)
    }
  }
  function drawFlakes(layers) {
    // Bei Tageslicht wirken Flocken vor hellem Himmel und Schnee grau umrandet – sonst sieht man sie nicht.
    const rim = leaving ? 0.35 : 0.4 * env.light
    for (const f of flakes) {
      if (!layers.includes(f.layer)) continue
      const L = LAYERS[f.layer]
      if (rim > 0.05 && f.r >= 1.3) {
        ctx.fillStyle = `rgba(80,100,145,${rim * L.alpha * Math.max(0, f.fade)})`
        ctx.beginPath()
        ctx.arc(f.x, f.y, f.r / 2 + 0.6, 0, TAU)
        ctx.fill()
      }
      ctx.fillStyle = `rgba(255,255,255,${L.alpha * Math.max(0, f.fade)})`
      if (f.r < 1.3) ctx.fillRect(f.x, f.y, f.r, f.r)
      else {
        ctx.beginPath()
        ctx.arc(f.x, f.y, f.r / 2, 0, TAU)
        ctx.fill()
      }
    }
  }

  // ---- Neuschnee vorne am Boden: wächst beim Schneien, sackt bei klarem Wetter langsam zusammen
  const drift = Array.from({ length: width }, (_, x) => 2 + Math.sin(x / 17) * 0.8 + Math.sin(x / 7 + 1) * 0.4)
  function addSnow(x, r) {
    const amount = r * 0.05
    for (let dx = -2; dx <= 2; dx++) {
      const xi = x + dx
      if (xi >= 0 && xi < width) drift[xi] = Math.min(9, drift[xi] + amount * (1 - Math.abs(dx) / 3))
    }
  }
  function updateDrift(dt) {
    const melt = weather.level < 0.1 ? dt / 400000 : 0
    for (let x = 0; x < width; x++) {
      if (drift[x] > 1.5) drift[x] -= melt
      // glätten: Schnee rieselt seitlich nach
      if (x > 0 && Math.abs(drift[x] - drift[x - 1]) > 1.2) {
        const m = (drift[x] + drift[x - 1]) / 2
        drift[x] = lerp(drift[x], m, 0.3)
        drift[x - 1] = lerp(drift[x - 1], m, 0.3)
      }
    }
  }
  function drawDrift(g) {
    const top = mix(mix([248, 251, 255], [150, 170, 215], 1 - env.light), [255, 220, 200], env.warm * 0.2)
    const shade = mix(top, [120, 140, 190], 0.25)
    for (let x = 0; x < width; x++) {
      const h = drift[x]
      g.fillStyle = rgb(top)
      g.fillRect(x, height - h, 1, h)
      g.fillStyle = rgb(shade)
      g.fillRect(x, height - h, 1, 0.8)
    }
  }

  // ---- Pfotenabdrücke im Neuschnee, die langsam wieder zuschneien
  const prints = []
  function drawPrints(dt) {
    for (let i = prints.length - 1; i >= 0; i--) {
      const p = prints[i]
      p.cover += (dt * (0.02 + weather.level)) / 50000
      if (p.cover >= 1) {
        prints.splice(i, 1)
        continue
      }
      ctx.fillStyle = `rgba(110,130,175,${0.75 * (1 - p.cover)})`
      ctx.fillRect(p.x, height - drift[clamp(Math.round(p.x), 0, width - 1)] + p.dy, 1.6, 1)
    }
  }

  // ---- Rauch aus den Schornsteinen
  const smoke = []
  let nextPuff = 0
  function updateSmoke(dt, g) {
    if (now >= nextPuff && !leaving) {
      nextPuff = now + rand(250, 450)
      const [x, y] = pick(CHIMNEYS)
      smoke.push({ x: x + rand(-0.5, 0.5), y, age: 0, life: rand(2500, 4000) })
    }
    const c = mix([225, 228, 235], [95, 105, 135], 1 - env.light)
    for (let i = smoke.length - 1; i >= 0; i--) {
      const s = smoke[i]
      s.age += dt
      const k = s.age / s.life
      if (k >= 1) {
        smoke.splice(i, 1)
        continue
      }
      s.y -= 0.007 * dt
      s.x += (weather.wind * 0.6 + 0.0015) * dt
      g.fillStyle = rgb(c, 0.45 * (1 - k))
      g.beginPath()
      g.arc(s.x, s.y, 1.2 + k * 3, 0, TAU)
      g.fill()
    }
  }

  // ---- Schnee rutscht ab und zu von einem Dach
  const slides = []
  let nextSlide = rand(20000, 60000)
  function updateSlides(dt) {
    if (now >= nextSlide && !leaving) {
      nextSlide = now + rand(40000, 110000)
      const [x, y] = pick(EAVES)
      for (let i = 0; i < 14; i++) slides.push({ x: x + rand(-3, 3), y: y + rand(-1, 1), vx: rand(-0.004, 0.004), vy: rand(0, 0.01), r: rand(0.8, 1.8), age: 0 })
    }
    for (let i = slides.length - 1; i >= 0; i--) {
      const s = slides[i]
      s.age += dt
      s.vy += 0.00004 * dt
      s.x += s.vx * dt
      s.y += s.vy * dt
      if (s.y > ROAD_Y + 2 || s.age > 2500) slides.splice(i, 1)
    }
  }
  function drawSlides() {
    ctx.fillStyle = rgb(mix([255, 255, 255], [170, 185, 225], 1 - env.light))
    for (const s of slides) {
      ctx.beginPath()
      ctx.arc(s.x, s.y, s.r, 0, TAU)
      ctx.fill()
    }
  }

  // ---- Fensterlichter: jedes Fenster hat eigene Zeiten
  const lamps = WINDOWS.map(([x, y, w, h]) => {
    const church = x >= 138 && x <= 165
    const c = createCanvas(w, h)
    const g = c.getContext('2d')
    g.drawImage(windowMask, x, y, w, h, 0, 0, w, h)
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = church ? '#ffd27a' : pick(['#ffd88a', '#ffcf73', '#ffe3a3', '#ffc46b'])
    g.fillRect(0, 0, w, h)
    return {
      x, y, c, church, glow: 0,
      dusk: rand(-7, -0.5), // geht an, wenn die Sonne so tief steht
      off: church ? 20 + rand(0, 0.5) : rand(21, 24.8), // Stunde, zu der es ausgeht (über 24 = nach Mitternacht)
      morning: Math.random() < 0.5 ? rand(5.5, 7.5) : null,
      flicker: rand(0, TAU),
    }
  })
  function lampWanted(l) {
    const { hour, sun } = env
    const h = hour < 12 ? hour + 24 : hour
    let off = l.off
    if (env.christkind) off = l.church ? 24.5 : Math.max(off, 24.3) // Heiliger Abend: Christmette, alle lange auf
    if (env.silvester) off = 25.5
    if (hour >= 12 && sun.alt < l.dusk) return h < off
    if (hour < 12 && h < off && sun.alt < l.dusk) return true // nach Mitternacht noch wach
    if (l.morning !== null && hour >= l.morning && hour < 12 && sun.alt < 2) return true
    return false
  }
  function drawLamps(dt) {
    for (const l of lamps) {
      l.glow = clamp(l.glow + (lampWanted(l) ? 1 : -1) * (dt / 1500), 0, 1)
      if (l.glow <= 0) continue
      ctx.globalAlpha = l.glow * (0.9 + 0.1 * Math.sin(now / 300 + l.flicker))
      ctx.drawImage(l.c, l.x, l.y)
    }
    ctx.globalAlpha = 1
  }

  // ---- Lichter am Christbaum (Adventzeit, ab der Dämmerung)
  const BULB_COLORS = ['#ff4d4d', '#ffd23f', '#4da3ff', '#5cff7a', '#ffffff', '#ff8cf0']
  const bulbs = BULBS.map(([x, y], i) => ({ x, y, c: i % BULB_COLORS.length, p: rand(0, TAU) }))
  let treeGlow = 0
  function drawTreeLights(dt) {
    const on = env.advent && env.sun.alt < 4 && (env.hour >= 12 || env.hour < 1 || env.silvester)
    treeGlow = clamp(treeGlow + (on ? 1 : -1) * (dt / 2000), 0, 1)
    if (treeGlow <= 0) return
    const chase = Math.floor(now / 700)
    ctx.save()
    for (const [i, b] of bulbs.entries()) {
      const c = BULB_COLORS[(b.c + chase) % BULB_COLORS.length]
      const tw = 0.55 + 0.45 * Math.sin(now / 260 + b.p)
      ctx.globalAlpha = treeGlow * tw * 0.35
      ctx.fillStyle = c
      ctx.beginPath()
      ctx.arc(b.x, b.y, 2.4, 0, TAU)
      ctx.fill()
      ctx.globalAlpha = treeGlow * (0.6 + 0.4 * tw)
      ctx.beginPath()
      ctx.arc(b.x, b.y, 1.1, 0, TAU)
      ctx.fill()
      if (i === 0) {
        // Stern an der Spitze leuchtet
        const star = ctx.createRadialGradient(...TREE_STAR, 0, ...TREE_STAR, 7)
        star.addColorStop(0, `rgba(255,230,120,${0.7 * treeGlow})`)
        star.addColorStop(1, 'rgba(255,230,120,0)')
        ctx.globalAlpha = 1
        ctx.fillStyle = star
        ctx.fillRect(TREE_STAR[0] - 7, TREE_STAR[1] - 7, 14, 14)
      }
    }
    ctx.restore()
  }

  // ---- Himmel
  const skyBg = createCanvas(width, height)
  const stars = Array.from({ length: 40 }, () => ({ x: rand(0, width), y: rand(0, 42), s: rand(0.8, 1.5), p: rand(0, TAU) }))
  const clouds = Array.from({ length: 9 }, (_, i) => ({ x: (i / 9) * (width + 60) - 30, y: rand(2, 34), s: rand(0.8, 1.4), v: rand(0.001, 0.0025) }))
  const azToX = (az) => ((az - 70) / 220) * width
  const altToY = (alt) => Math.max(8, HORIZON - (alt / 25) * (HORIZON - 10))
  let skyOvercast = -1
  function paintSky() {
    skyOvercast = weather.level
    const [top, bottom] = skyColors(env.sun.alt)
    // Bei Schneefall grau verhangen (gleiche Helligkeit, weniger Farbe)
    const grey = (c) => {
      const l = (c[0] + c[1] + c[2]) / 3
      return mix(c, [l * 0.95, l, l * 1.08], 0.65 * weather.level)
    }
    const g = skyBg.getContext('2d')
    const grad = g.createLinearGradient(0, 0, 0, 80)
    grad.addColorStop(0, rgb(grey(top)))
    grad.addColorStop(1, rgb(grey(bottom)))
    g.fillStyle = grad
    g.fillRect(0, 0, width, height)
  }
  function drawSky(dt) {
    if (Math.abs(weather.level - skyOvercast) > 0.03) paintSky()
    ctx.drawImage(skyBg, 0, 0)
    const clear = 1 - weather.level
    if (env.dark > 0 && clear > 0.05) {
      for (const s of stars) {
        ctx.fillStyle = `rgba(255,255,240,${env.dark * clear * (0.55 + 0.45 * Math.sin(now / 700 + s.p))})`
        ctx.fillRect(s.x, s.y, s.s, s.s)
      }
    }
    drawMoon(clear)
    drawSun(clear)
    // Wolken: bei Schneefall viele und dicht
    const cBase = mix(mix([250, 250, 252], [255, 196, 176], env.warm * clear), [60, 68, 100], 1 - env.light)
    const shown = Math.round(2 + 7 * weather.level)
    ctx.fillStyle = rgb(mix(cBase, [150, 156, 172], weather.level * env.light * 0.4), lerp(0.55, 0.92, Math.max(env.light, weather.level * 0.6)))
    for (const [i, c] of clouds.entries()) {
      c.x += (c.v + weather.wind * 0.08) * dt
      if (c.x > width + 40) c.x = -40
      if (c.x < -40) c.x = width + 40
      if (i >= shown) continue
      ctx.beginPath()
      for (const [dx, dy, r] of [[0, 0, 7], [9, -4, 9], [19, 0, 7.5], [9, 3, 7.5], [-7, 2, 5], [26, 3, 5]]) {
        ctx.moveTo(c.x + dx * c.s + r * c.s, c.y + dy * c.s)
        ctx.arc(c.x + dx * c.s, c.y + dy * c.s, r * c.s, 0, TAU)
      }
      ctx.fill()
    }
  }
  const moonCanvas = createCanvas(16, 16)
  let moonPhase = -1
  function drawMoon(clear) {
    const { alt, az, phase } = env.moon
    if (alt < -2 || clear < 0.1) return
    const lit = (1 - Math.cos(phase * TAU)) / 2
    if (lit < 0.03) return
    if (Math.abs(phase - moonPhase) > 0.002) {
      moonPhase = phase
      const g = moonCanvas.getContext('2d')
      const r = 6
      g.clearRect(0, 0, 16, 16)
      g.globalCompositeOperation = 'source-over'
      g.fillStyle = '#fef9c3'
      g.beginPath()
      g.arc(8, 8, r, 0, TAU)
      g.fill()
      const waxing = phase < 0.5
      g.globalCompositeOperation = 'destination-out'
      g.beginPath()
      g.arc(8, 8, r + 0.5, waxing ? Math.PI / 2 : -Math.PI / 2, waxing ? (3 * Math.PI) / 2 : Math.PI / 2)
      g.fill()
      if (lit > 0.5) {
        g.globalCompositeOperation = 'source-over'
        g.beginPath()
        g.ellipse(8, 8, r * (2 * lit - 1), r, 0, 0, TAU)
        g.fill()
      } else {
        g.beginPath()
        g.ellipse(8, 8, r * (1 - 2 * lit), r, 0, 0, TAU)
        g.fill()
      }
      g.globalCompositeOperation = 'source-over'
    }
    ctx.save()
    ctx.globalAlpha = clamp(0.35 + env.dark, 0.35, 1) * clear
    ctx.drawImage(moonCanvas, azToX(az) - 8, altToY(alt) - 8)
    ctx.restore()
  }
  function drawSun(clear) {
    const { alt, az } = env.sun
    if (alt < -2) return
    const x = azToX(az)
    const y = altToY(alt)
    const low = clamp(1 - alt / 12, 0, 1)
    const core = mix([255, 238, 150], [255, 150, 70], low)
    const a = 0.25 + 0.75 * clear // hinter Schneewolken nur ein heller Fleck
    const glow = ctx.createRadialGradient(x, y, 2, x, y, 18)
    glow.addColorStop(0, rgb(core, 0.6 * a))
    glow.addColorStop(1, rgb(core, 0))
    ctx.fillStyle = glow
    ctx.fillRect(x - 18, y - 18, 36, 36)
    ctx.fillStyle = rgb(core, a)
    ctx.beginPath()
    ctx.arc(x, y, 6 + low * 2, 0, TAU)
    ctx.fill()
  }

  // ---- Bewohner. Jeder hat einen eigenen kleinen Ablauf; draw() liefert [frame, x, y, f, o] oder nichts.
  const scene = createCanvas(width, height) // Landschaft + Figuren, im Licht der Tageszeit eingefärbt
  const sg = scene.getContext('2d')

  // Rodler: tagsüber den Hang hinunter, mit dem Schlitten wieder hinauf
  const sledder = { phase: 'off', x: 0, t0: 0 }
  function updateSledder(dt) {
    const day = env.sun.alt > 1 && weather.level < 0.9
    const s = sledder
    if (s.phase === 'off') {
      if (day && !leaving) Object.assign(s, { phase: 'up', x: 214, v: 0, alpha: 0 })
      return null
    }
    s.alpha = clamp(s.alpha + (day && !leaving ? 1 : -1) * (dt / 800), 0, 1) // abends nach Hause: ausblenden
    if (s.alpha <= 0 && !day) {
      s.phase = 'off'
      return null
    }
    const top = HILL.at(-1)[0] - 4
    if (s.phase === 'up') {
      s.x += 0.009 * dt
      if (s.x >= top) Object.assign(s, { phase: 'wait', t0: now, wait: rand(800, 2500) })
      const frame = Math.floor(s.x / 3) % 2 ? 'pull2' : 'pull1'
      return [frame, s.x, along(HILL, s.x), 1, { alpha: s.alpha, rot: Math.atan(slopeAt(s.x)) * 0.6 }]
    }
    if (s.phase === 'wait') {
      if (now - s.t0 > s.wait) Object.assign(s, { phase: 'down', v: 0.02 })
      return ['sled', s.x, along(HILL, s.x), -1, { alpha: s.alpha, rot: Math.atan(slopeAt(s.x)) }]
    }
    // hinunter: am Hang schneller, unten im Flachen ausrollen
    const sl = slopeAt(s.x)
    s.v = clamp(s.v + (-sl * 0.00025 - 0.000015) * dt, 0, 0.09) // Gefälle treibt an, Schnee bremst
    s.x -= s.v * dt
    if (s.v <= 0.001 || s.x <= 196) Object.assign(s, { phase: 'up' }) // unten in der Taste wieder hinauf
    return ['sled', s.x, along(HILL, s.x), -1, { alpha: s.alpha, rot: Math.atan(sl) }]
  }
  const slopeAt = (x) => (along(HILL, x + 3) - along(HILL, x - 3)) / 6

  // Eisläuferin: gleitet tagsüber Runden auf dem Teich
  const skater = { a: rand(0, TAU), alpha: 0 }
  function updateSkater(dt) {
    const day = env.sun.alt > 0 && weather.level < 0.95 && !leaving
    skater.alpha = clamp(skater.alpha + (day ? 1 : -1) * (dt / 1000), 0, 1)
    if (skater.alpha <= 0) return null
    skater.a += dt * 0.00035
    const x = POND.cx + Math.cos(skater.a) * POND.rx
    const y = POND.cy + Math.sin(skater.a) * POND.ry
    const f = -Math.sin(skater.a) >= 0 ? 1 : -1 // Bewegungsrichtung
    return [Math.floor(now / 650) % 2 ? 'skate2' : 'skate1', x, y, f, { alpha: skater.alpha }]
  }

  // Schneemann: wird vormittags gebaut (10–11:30 Uhr) und steht dann bis zum nächsten Morgen
  function snowmanParts() {
    const h = env.hour
    const out = []
    if (h >= 9 && h < 10) return out // frisch Schnee, noch nichts gebaut
    let stage = 3
    if (h >= 10 && h < 10.6) stage = 1
    else if (h >= 10.6 && h < 11.3) stage = 2
    out.push([`snow${stage}`, SNOWMAN.x, SNOWMAN.y, 1, {}])
    if (h >= 10 && h < 11.3 && env.sun.alt > 0 && !leaving) {
      const x = SNOWMAN.x - 15 + Math.sin(now / 900) * 3 // schiebt die nächste Kugel hin und her
      out.push(['push', x, SNOWMAN.y + 1, 1, {}])
    }
    return out
  }

  // Wanderer auf der Dorfstraße: Pferdeschlitten, Krampus, Nikolo
  const walkers = []
  let nextSleigh = rand(15000, 50000)
  let nextFolk = rand(3000, 10000)
  function updateWalkers(dt) {
    if (!leaving) {
      if (now >= nextSleigh) {
        nextSleigh = now + rand(60000, 160000)
        if (env.hour >= 7 && env.hour < 22) {
          const f = Math.random() < 0.5 ? 1 : -1
          walkers.push({ kind: 'sleigh', f, x: f > 0 ? -20 : width + 20, v: 0.022, frames: ['sleigh1', 'sleigh2', 'sleigh3'], step: 140 })
        }
      }
      if (now >= nextFolk && (env.krampus || env.nikolo)) {
        nextFolk = now + rand(35000, 70000)
        const f = Math.random() < 0.5 ? 1 : -1
        const x = f > 0 ? -12 : width + 12
        if (env.nikolo) walkers.push({ kind: 'nikolo', f, x, v: 0.012, frames: ['nikolo1', 'nikolo2'], step: 380 })
        // Krampus läuft hinterher (oder allein durch die Krampusnacht) und hüpft dabei wild herum
        if (env.krampus) walkers.push({ kind: 'krampus', f, x: x - f * (env.nikolo ? 26 : 0), v: 0.012, frames: ['krampus1', 'krampus2'], step: 240, hop: true })
      }
    }
    const out = []
    for (let i = walkers.length - 1; i >= 0; i--) {
      const w = walkers[i]
      w.x += w.f * w.v * dt
      if (w.x < -40 || w.x > width + 40) {
        walkers.splice(i, 1)
        continue
      }
      const frame = w.frames[Math.floor(now / w.step) % w.frames.length]
      const hop = w.hop ? -Math.abs(Math.sin(now / 240)) * 2 : 0
      out.push([frame, w.x, ROAD_Y + hop, w.f, { alpha: leaving ? 0 : 1 }])
    }
    return out
  }

  // Fuchs: in der Dämmerung und nachts quer durch den Vordergrund, schnüffelt, setzt sich, hinterlässt Spuren
  const fox = { on: false, next: rand(5000, 25000) }
  function updateFox(dt) {
    if (!fox.on) {
      if (now < fox.next || leaving || env.sun.alt > 4) return null
      const f = Math.random() < 0.5 ? 1 : -1
      Object.assign(fox, { on: true, f, x: f > 0 ? -14 : width + 14, mode: 'trot', t0: now, stops: 1 + Math.floor(rand(0, 2)), lastPrint: 0 })
    }
    const groundY = (x) => height - drift[clamp(Math.round(x), 0, width - 1)] + 1
    if (fox.mode === 'trot') {
      fox.x += fox.f * 0.03 * dt
      if (Math.abs(fox.x - fox.lastPrint) > 5) {
        fox.lastPrint = fox.x
        prints.push({ x: fox.x - fox.f * 6, dy: Math.random() < 0.5 ? 0.5 : 1.5, cover: 0 })
        prints.push({ x: fox.x + fox.f * 5, dy: Math.random() < 0.5 ? 0.5 : 1.5, cover: 0 })
      }
      if (fox.stops > 0 && fox.x > 40 && fox.x < width - 40 && Math.random() < dt / 4000) {
        fox.stops--
        Object.assign(fox, { mode: Math.random() < 0.6 ? 'sniff' : 'sit', t0: now, dur: rand(1500, 3500) })
      }
      if (fox.x < -20 || fox.x > width + 20) {
        Object.assign(fox, { on: false, next: now + rand(90000, 240000) })
        return null
      }
      return [['fox1', 'fox2', 'fox3', 'fox4'][Math.floor(fox.x / 4 + 400) % 4], fox.x, groundY(fox.x), fox.f, { alpha: leaving ? 0 : 1 }]
    }
    if (now - fox.t0 > fox.dur) fox.mode = 'trot'
    return [fox.mode === 'sit' ? 'foxSit' : 'foxSniff', fox.x, groundY(fox.x), fox.f, { alpha: leaving ? 0 : 1 }]
  }

  // Christkind: am Heiligen Abend fliegt es über den Himmel und zieht eine goldene Funkenspur
  const angel = { on: false, next: rand(3000, 12000) }
  const sparks = []
  function updateAngel(dt) {
    if (!angel.on) {
      if (!env.christkind || now < angel.next || leaving) return
      const f = Math.random() < 0.5 ? 1 : -1
      Object.assign(angel, { on: true, f, x: f > 0 ? -15 : width + 15, y: rand(14, 32), t0: now })
    }
    angel.x += angel.f * 0.03 * dt
    const y = angel.y + Math.sin((now - angel.t0) / 500) * 3
    if (Math.random() < dt / 40) sparks.push({ x: angel.x - angel.f * 6, y: y + rand(-2, 3), vx: rand(-0.004, 0.004), vy: rand(0.002, 0.008), age: 0, life: rand(600, 1300) })
    if (angel.x < -25 || angel.x > width + 25) Object.assign(angel, { on: false, next: now + rand(25000, 50000) })
    angel.cur = [Math.floor(now / 220) % 2 ? 'angel2' : 'angel1', angel.x, y, angel.f]
  }
  function drawAngel(dt) {
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i]
      s.age += dt
      if (s.age >= s.life) {
        sparks.splice(i, 1)
        continue
      }
      s.x += s.vx * dt
      s.y += s.vy * dt
      ctx.fillStyle = `rgba(255,220,110,${1 - s.age / s.life})`
      ctx.fillRect(s.x, s.y, 1.2, 1.2)
    }
    if (!angel.on || leaving) return
    const [frame, x, y, f] = angel.cur
    const halo = ctx.createRadialGradient(x, y, 2, x, y, 16)
    halo.addColorStop(0, 'rgba(255,240,180,0.45)')
    halo.addColorStop(1, 'rgba(255,240,180,0)')
    ctx.fillStyle = halo
    ctx.fillRect(x - 16, y - 16, 32, 32)
    drawSprite(ctx, frame, x, y, f)
  }

  // Feuerwerk zu Silvester (um Mitternacht besonders viel)
  const rockets = []
  const embers = []
  const flashes = []
  let nextRocket = 0
  function drawFireworks(dt) {
    if (env.silvester && !leaving && now >= nextRocket) {
      nextRocket = now + (env.midnight ? rand(250, 900) : rand(8000, 25000))
      rockets.push({ x: rand(20, width - 20), y: 130, vx: rand(-0.006, 0.006), vy: -rand(0.115, 0.14), burst: rand(12, 38), c: pick([[255, 90, 90], [255, 210, 80], [120, 200, 255], [150, 255, 150], [255, 140, 240], [255, 255, 255]]) })
    }
    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i]
      r.x += r.vx * dt
      r.y += r.vy * dt
      r.vy += 0.00003 * dt
      ctx.fillStyle = 'rgba(255,230,180,0.9)'
      ctx.fillRect(r.x, r.y, 1, 2)
      if (r.y <= r.burst || r.vy >= 0) {
        rockets.splice(i, 1)
        const n = 40
        const power = rand(0.032, 0.05)
        for (let k = 0; k < n; k++) {
          const a = (k / n) * TAU + rand(-0.08, 0.08)
          const v = power * rand(0.75, 1)
          embers.push({ x: r.x, y: r.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, life: rand(1100, 1700), c: r.c })
        }
        flashes.push({ x: r.x, y: r.y, age: 0, c: r.c })
      }
    }
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i]
      f.age += dt
      if (f.age > 350) {
        flashes.splice(i, 1)
        continue
      }
      const glow = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, 22)
      glow.addColorStop(0, rgb(mix(f.c, [255, 255, 255], 0.5), 0.6 * (1 - f.age / 350)))
      glow.addColorStop(1, rgb(f.c, 0))
      ctx.fillStyle = glow
      ctx.fillRect(f.x - 22, f.y - 22, 44, 44)
    }
    for (let i = embers.length - 1; i >= 0; i--) {
      const e = embers[i]
      e.age += dt
      if (e.age >= e.life) {
        embers.splice(i, 1)
        continue
      }
      e.vx *= 0.975
      e.vy = e.vy * 0.975 + 0.00002 * dt
      e.x += e.vx * dt
      e.y += e.vy * dt
      const k = e.age / e.life
      const a = k < 0.7 ? 1 : (1 - k) / 0.3 // erst hell, am Ende verglühen (und funkeln)
      const tw = k > 0.6 && Math.random() < 0.3 ? 0.3 : 1
      ctx.fillStyle = rgb(mix(e.c, [255, 255, 255], 0.25), 0.25 * a)
      ctx.fillRect(e.x - 1, e.y - 1, 3, 3)
      ctx.fillStyle = rgb(mix(e.c, [255, 255, 255], 0.35), a * tw)
      ctx.fillRect(e.x - 0.5, e.y - 0.5, 1.8, 1.8)
    }
  }

  // ---- Bild zusammensetzen
  let leaving = false
  let leftAt = 0
  updateEnv()
  for (let i = 0; i < 90 * weather.level; i++) spawnFlake(i % 3, true) // es schneit schon, wenn das Bild erscheint

  const draw = (t) => {
    const dt = Math.min(t - last, 500)
    last = t
    now = t
    updateEnv()
    updateWeather(dt)
    updateFlakes(dt)
    updateDrift(dt)
    updateSlides(dt)
    updateAngel(dt)

    if (leaving) {
      ctx.clearRect(0, 0, width, height)
      drawFlakes([1, 2])
      return
    }

    drawSky(dt)
    drawFireworks(dt)
    drawFlakes([0]) // ferne Flocken vor den Bergen

    // Landschaft und Figuren im Licht der Tageszeit
    sg.clearRect(0, 0, width, height)
    sg.drawImage(land, 0, 0, width, height)
    const actors = [...snowmanParts(), ...updateWalkers(dt), updateSkater(dt), updateSledder(dt), updateFox(dt)].filter(Boolean)
    actors.sort((a, b) => a[2] - b[2]) // weiter hinten zuerst
    for (const [frame, x, y, f, o] of actors) drawSprite(sg, frame, x, y, f, o)
    drawDrift(sg)
    sg.save()
    sg.globalCompositeOperation = 'source-atop'
    sg.fillStyle = `rgba(18,28,78,${0.42 * (1 - env.light)})`
    sg.fillRect(0, 0, width, height)
    if (env.warm > 0) {
      sg.fillStyle = `rgba(255,140,80,${0.12 * env.warm})`
      sg.fillRect(0, 0, width, height)
    }
    sg.restore()
    ctx.drawImage(scene, 0, 0)

    drawLamps(dt)
    drawTreeLights(dt)
    updateSmoke(dt, ctx)
    drawPrints(dt)
    drawSlides()
    drawFlakes([1, 2])
    drawAngel(dt)
  }

  // Tastendruck: Landschaft weg, die letzten Flocken schweben noch über die Tasten und schmelzen.
  draw.leave = () => {
    leaving = true
    leftAt = now
  }
  draw.done = () => leaving && (now - leftAt > 2500 || !flakes.some((f) => f.layer > 0))

  // Für Tests
  draw.state = () => ({ env, weather, flakes: flakes.length, sledder, skater, fox, walkers, angel, drift, rockets, embers })
  return draw
}
