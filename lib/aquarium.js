// Bildschirmschoner „aquarium“: ein bunt eingerichtetes Aquarium über alle 6 Tasten.
//
// Fische ziehen ihre Bahnen und drehen sich dabei richtig um (sie werden kurz schmal), ein Neonschwarm folgt seinem
// Anführer, die Clownfische bleiben bei ihrer Anemone, das Seepferdchen beim Seegras. Der Kugelfisch bläht sich ab und
// zu auf, die Qualle pumpt sich nach oben und sinkt langsam wieder, die Krabbe läuft seitwärts über den Sand und
// versteckt sich in der Felshöhle. Pflanzen wiegen sich, aus der Felshöhle perlt Luft, die Schatzkiste geht ab und zu
// auf und lässt einen Schwall Blasen frei. Manchmal gibt es Futter: Flocken sinken herab, die Fische holen sie sich.
// Selten kriecht eine Schnecke vorne über die Scheibe.
// Licht nach der echten Uhrzeit: tagsüber an, nachts aus (dunkelblau, Fische ruhig und weiter unten), dazwischen
// gedimmt wie eine Aquarienlampe mit Dämmerung.
//
// Grafiken: lib/assets/aquarium*.png, gebaut von art/aquarium/build.py aus KI-Bildern (OpenRouter, openai/gpt-image-2.6-sunburst).
// Schnittstelle wie alle Effekte: aquarium(ctx, layout, options) liefert draw(t).
// Zeit: options.date() (für Tests), sonst die echte Uhr bzw. AQUARIUM_TIME (ISO-Zeit, läuft ab dort weiter).
import fs from 'node:fs'
import { createCanvas, Image } from '@napi-rs/canvas'

const TAU = Math.PI * 2
const rand = (min, max) => min + Math.random() * (max - min)
const pick = (list) => list[Math.floor(Math.random() * list.length)]
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const lerp = (a, b, k) => a + (b - a) * k
const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2)

function loadAsset(name) {
  const img = new Image()
  img.src = fs.readFileSync(new URL(`./assets/${name}`, import.meta.url))
  return img
}

const KEY = 80
const GAP = 16
const PITCH = KEY + GAP
// Steht etwas (Mitte x) gut sichtbar auf einer Taste? m = Mindestabstand zur Lücke
const onKey = (x, m = 10) => {
  const k = ((x % PITCH) + PITCH) % PITCH
  return k >= m && k <= KEY - m
}

// ---- Atlas und Aufstellung (Ausgabe von art/aquarium/build.py)
const SPRITES = {
  clown: [0, 0, 20, 14], blueTang: [21, 0, 23, 15], yellowTang: [45, 0, 19, 16], angel: [65, 0, 22, 25],
  neon: [88, 0, 11, 5], puffer: [100, 0, 18, 10], puffed: [119, 0, 22, 20], goldfish: [142, 0, 23, 20],
  seahorse: [166, 0, 14, 22], crab: [181, 0, 17, 14], snail: [199, 0, 13, 9], jelly: [213, 0, 20, 24],
  seaweed: [234, 0, 28, 62], stems: [263, 0, 31, 56], chest: [295, 0, 24, 20], chestOpen: [320, 0, 24, 23],
}
const PLANTS = [['seaweed', 14, 167], ['stems', 253, 167]] // Fußpunkt (Mitte unten)
const CHEST = { x: 224, y: 167 }
const CAVE = { x: 52, y: 162 } // Felshöhle: Krabbenversteck, Luftsprudler
const ANEMONE = { x: 110, y: 146 }
const CASTLE_WINDOW = { x: 133, y: 131 }
const SAND = 160 // hier laufen Krabbe und liegen Flocken

export function aquarium(ctx, { width, height }, options = {}) {
  const atlas = loadAsset('aquarium.png')
  const background = loadAsset('aquarium-bg.png')

  // ---- Zeit
  const startReal = process.env.AQUARIUM_TIME ? Date.parse(process.env.AQUARIUM_TIME) : NaN
  const bootReal = Date.now()
  const date = () => {
    if (options.date) return options.date()
    if (!Number.isNaN(startReal)) return new Date(startReal + (Date.now() - bootReal))
    return new Date()
  }
  // Lampe: 0 = aus (Nacht), 1 = an; morgens und abends je 45 min Dämmerung
  function lampLevel() {
    const d = date()
    const h = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
    if (h >= 7.75 && h < 21.5) return 1
    if (h >= 7 && h < 7.75) return ease((h - 7) / 0.75)
    if (h >= 21.5 && h < 22.25) return 1 - ease((h - 21.5) / 0.75)
    return 0
  }
  let lamp = lampLevel()
  let lampAt = 0

  function sprite(name, x, y, { sx = 1, sy = 1, rot = 0, alpha = 1, ax = 0.5, ay = 0.5 } = {}) {
    if (alpha <= 0.01 || Math.abs(sx) < 0.02) return
    const [fx, fy, fw, fh] = SPRITES[name]
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.translate(x, y)
    if (rot) ctx.rotate(rot)
    ctx.scale(sx, sy)
    ctx.drawImage(atlas, fx, fy, fw, fh, -fw * ax, -fh * ay, fw, fh)
    ctx.restore()
  }

  // ---- Fische
  // Jeder Fisch hat eine Blickrichtung face (−1 … 1): beim Umdrehen läuft sie über 0, der Fisch wird kurz schmal.
  const TOP = 12
  const BOTTOM = 146
  function makeFish(kind, speed, band, extra = {}) {
    const dir = Math.random() < 0.5 ? 1 : -1
    return {
      kind, speed, band, dir, face: dir, x: rand(20, width - 20), y: rand(...band), tx: null, ty: null,
      pause: 0, phase: rand(0, TAU), wob: rand(0, TAU), ...extra,
    }
  }
  const cruisers = [
    makeFish('blueTang', 0.022, [TOP + 6, 120]),
    makeFish('yellowTang', 0.02, [TOP + 6, 130]),
    makeFish('angel', 0.012, [TOP + 10, 115]),
    makeFish('goldfish', 0.016, [TOP + 8, 135]),
    makeFish('puffer', 0.009, [40, BOTTOM - 4], { puff: 0, nextPuff: rand(20000, 60000) }),
  ]
  const clowns = [0, 1].map((i) =>
    makeFish('clown', 0.014, [ANEMONE.y - 26, ANEMONE.y - 4], { home: ANEMONE, range: 22, x: ANEMONE.x + (i ? 12 : -10) }),
  )
  const seahorse = { x: 36, y: 128, face: 1, dir: 1, phase: 0, tx: 36, ty: 128, pause: 0 }
  // Neonschwarm: ein unsichtbarer Anführer zieht, die Neons folgen mit Versatz und etwas Verzögerung
  const leader = makeFish('neon', 0.03, [TOP + 10, 125])
  const school = Array.from({ length: 7 }, (_, i) => ({
    ox: -((i % 4) * 7 + rand(0, 3)), oy: (Math.floor(i / 4) * 6 - 3) + rand(-2, 2) + (i % 2 ? 3 : -3),
    x: leader.x, y: leader.y, face: leader.dir, phase: rand(0, TAU), lag: rand(0.0025, 0.0045),
  }))

  const flakes = []
  let nextFeed = rand(60000, 180000)

  // Neues Ziel: weit weg in der eigenen Tiefe; nachts weiter unten. Bleibt er dort stehen, dann auf einer Taste.
  function newTarget(f) {
    const night = 1 - lamp
    const [lo, hi] = f.band
    const low = lerp(lo, Math.max(lo, hi - 40), night * 0.8)
    if (f.home) {
      f.tx = f.home.x + rand(-10, 18) // bei der Anemone, nicht in der Tastenlücke links davon
      f.ty = rand(lo, hi)
    } else {
      let tx
      do tx = rand(14, width - 14)
      while (Math.abs(tx - f.x) < 60 || !onKey(tx, 12))
      f.tx = tx
      f.ty = rand(low, hi)
    }
    f.dir = f.tx >= f.x ? 1 : -1
  }

  function nearestFlake(f, range) {
    let best = null
    let bd = range
    for (const fl of flakes) {
      const d = Math.hypot(fl.x - f.x, fl.y - f.y)
      if (d < bd) {
        bd = d
        best = fl
      }
    }
    return best
  }

  // Ein Schritt für einen schwimmenden Fisch (Kreuzer, Clownfisch, Anführer des Schwarms)
  function swim(f, dt) {
    const tempo = 0.35 + 0.65 * lamp // nachts gemächlich
    const food = lamp > 0.3 && !f.home ? nearestFlake(f, 140) : f.home ? nearestFlake(f, 40) : null
    if (food) {
      f.tx = food.x
      f.ty = food.y
      f.dir = food.x >= f.x ? 1 : -1
      f.pause = 0
      if (Math.hypot(food.x - f.x, food.y - f.y) < 5) {
        flakes.splice(flakes.indexOf(food), 1) // geschnappt
        f.gulp = 250
      }
    }
    if (f.pause > 0) {
      f.pause -= dt
      if (f.pause <= 0) newTarget(f)
    } else if (f.tx == null) newTarget(f)
    else {
      const turning = Math.abs(f.face - f.dir) > 0.3
      const fast = food ? 1.8 : 1
      const step = f.speed * tempo * fast * (turning ? 0.25 : 1) * dt
      const dx = f.tx - f.x
      f.x += clamp(dx, -step, step)
      f.y += (f.ty - f.y) * Math.min(1, dt * 0.0012 * fast)
      if (Math.abs(dx) < 2 && !food) {
        f.tx = null
        f.pause = Math.random() < 0.5 ? rand(400, 2500) : 0
        if (!f.pause) newTarget(f)
      }
    }
    // Umdrehen: face läuft durch 0
    f.face += clamp(f.dir - f.face, -dt / 200, dt / 200)
    f.phase += dt * (0.01 + f.speed * 0.4) * tempo
    if (f.gulp) f.gulp = Math.max(0, f.gulp - dt)
  }

  function drawFish(f, name = f.kind, { alpha = 1, scale = 1 } = {}) {
    const wiggle = Math.sin(f.phase) * 0.06 // Schwanzschlag
    const bob = Math.sin(f.phase * 0.35 + f.wob) * 0.7
    const tilt = f.ty != null ? clamp((f.ty - f.y) * 0.015, -0.25, 0.25) * Math.sign(f.face || 1) : 0
    const gulp = f.gulp ? 1 + 0.08 * Math.sin((f.gulp / 250) * Math.PI) : 1
    sprite(name, f.x, f.y + bob, { sx: f.face * (1 + wiggle) * scale * gulp, sy: (1 - wiggle * 0.4) * scale * gulp, rot: tilt, alpha })
  }

  // Kugelfisch: bläht sich auf (schnell), bleibt eine Weile rund, lässt dann langsam die Luft ab
  function updatePuffer(p, dt) {
    p.nextPuff -= dt
    if (p.puff === 0 && p.nextPuff <= 0) p.puff = 1
    if (p.puff > 0) {
      p.puff += dt
      if (p.puff > 4200) {
        p.puff = 0
        p.nextPuff = rand(40000, 90000)
      }
    }
  }
  function drawPuffer(p) {
    const e = p.puff
    if (!e) return drawFish(p, 'puffer')
    const k = e < 300 ? ease(e / 300) : e < 3200 ? 1 : 1 - ease((e - 3200) / 1000)
    const wobble = e < 3200 && e > 300 ? Math.sin(e / 90) * 0.03 : 0
    if (k < 1) drawFish(p, 'puffer', { alpha: 1 - k })
    drawFish(p, 'puffed', { alpha: k, scale: lerp(0.75, 1, k) + wobble })
  }

  function updateSchool(dt) {
    swim(leader, dt)
    for (const n of school) {
      const tx = leader.x + n.ox * leader.face
      const ty = leader.y + n.oy
      const k = Math.min(1, dt * n.lag)
      const vx = (tx - n.x) * k
      n.x += vx
      n.y += (ty - n.y) * k
      const want = Math.abs(vx) > 0.02 ? Math.sign(vx) : n.face >= 0 ? 1 : -1
      n.face += clamp(want - n.face, -dt / 160, dt / 160)
      n.phase += dt * 0.025
      n.ty = ty
      n.wob = n.wob ?? rand(0, TAU)
    }
  }

  // Seepferdchen: steht aufrecht beim Seegras, wippt, wechselt langsam die Höhe und schaut mal hierhin, mal dorthin
  function updateSeahorse(dt) {
    const s = seahorse
    s.phase += dt * 0.002
    s.pause -= dt
    if (s.pause <= 0) {
      s.tx = rand(30, 46)
      s.ty = rand(110, 140)
      s.pause = rand(4000, 9000)
      if (Math.random() < 0.4) s.dir = -s.dir
    }
    s.x += (s.tx - s.x) * Math.min(1, dt * 0.0006)
    s.y += (s.ty - s.y) * Math.min(1, dt * 0.0006)
    s.face += clamp(s.dir - s.face, -dt / 300, dt / 300)
  }
  const drawSeahorse = () =>
    sprite('seahorse', seahorse.x, seahorse.y + Math.sin(seahorse.phase) * 1.5, { sx: seahorse.face, rot: Math.sin(seahorse.phase * 0.7) * 0.06 })

  // Qualle: pumpt sich nach oben (Schirm zieht sich zusammen), sinkt dann langsam; treibt seitlich
  const jelly = { x: rand(40, width - 40), y: rand(40, 120), t: rand(0, 2000), vx: rand(-0.004, 0.004) }
  function updateJelly(dt) {
    const j = jelly
    j.t += dt
    const cycle = j.t % 2200
    const pump = cycle < 500 ? Math.sin((cycle / 500) * Math.PI) : 0
    j.pump = pump
    j.y += (pump > 0 ? -0.045 * pump : 0.006) * dt * (0.5 + 0.5 * lamp)
    if (j.y < 26) j.y = 26
    if (j.y > 128) j.t = 0 // unten angekommen: gleich wieder pumpen
    j.x += j.vx * dt
    if (j.x < 20 || j.x > width - 20) j.vx = -j.vx
    if (Math.random() < dt / 8000) j.vx = rand(-0.004, 0.004)
  }
  const drawJelly = (alpha) =>
    sprite('jelly', jelly.x, jelly.y, { sx: 1 + 0.08 * jelly.pump, sy: 1 - 0.14 * jelly.pump, alpha, ay: 0.35 })

  // Krabbe: läuft seitwärts zu Plätzen auf den Tasten, hebt die Scheren, versteckt sich ab und zu in der Felshöhle
  const crab = { x: 150, y: SAND, tx: 150, state: 'walk', t: 0, alpha: 1, phase: 0 }
  function crabSpot() {
    let x
    do x = rand(24, width - 24)
    while (!onKey(x, 12) || Math.abs(x - crab.x) < 40)
    return x
  }
  function updateCrab(dt) {
    const c = crab
    c.t += dt
    const tempo = 0.4 + 0.6 * lamp
    if (c.state === 'walk') {
      const step = 0.014 * tempo * dt
      c.x += clamp(c.tx - c.x, -step, step)
      c.phase += step / 2
      if (Math.abs(c.tx - c.x) < 0.5) {
        if (c.hide) Object.assign(c, { state: 'hiding', t: 0, hide: false })
        else Object.assign(c, { state: 'rest', t: 0, dur: rand(2500, 8000) })
      }
    } else if (c.state === 'rest') {
      if (c.t > c.dur) {
        c.hide = Math.random() < 0.3
        Object.assign(c, { state: 'walk', tx: c.hide ? CAVE.x : crabSpot() })
      }
    } else if (c.state === 'hiding') {
      c.alpha = Math.max(0, 1 - c.t / 600) // kriecht in die Höhle
      if (c.t > rand(12000, 30000)) Object.assign(c, { state: 'out', t: 0 })
    } else if (c.state === 'out') {
      c.alpha = Math.min(1, c.t / 600)
      if (c.t > 600) Object.assign(c, { state: 'walk', tx: crabSpot(), alpha: 1 })
    }
  }
  function drawCrab() {
    const c = crab
    const walking = c.state === 'walk'
    const leg = walking ? Math.sin(c.phase * 2.2) : 0
    const claws = c.state === 'rest' && c.t % 3000 < 600 ? Math.sin((c.t % 3000) / 600 * Math.PI) : 0 // Scheren heben
    sprite('crab', c.x, c.y + (walking ? Math.abs(leg) * -0.6 : 0), { ay: 1, rot: leg * 0.06, sy: 1 + claws * 0.08, alpha: c.alpha })
  }

  // Schnecke vorn auf der Scheibe: kommt selten, kriecht langsam quer über die Tasten
  const snail = { active: false, next: rand(60000, 200000), x: 0, y: 0, dir: 1, t: 0 }
  function updateSnail(dt) {
    const s = snail
    if (!s.active) {
      s.next -= dt
      if (s.next <= 0) {
        s.dir = Math.random() < 0.5 ? 1 : -1
        Object.assign(s, { active: true, x: s.dir > 0 ? -10 : width + 10, y: pick([30, 50, 70, 120]) + rand(-4, 4), t: 0 })
      }
      return
    }
    s.t += dt
    s.x += s.dir * 0.004 * dt
    s.y += Math.sin(s.t / 3000) * 0.002 * dt
    if (s.x < -14 || s.x > width + 14) Object.assign(s, { active: false, next: rand(180000, 400000) })
  }
  const drawSnail = () =>
    snail.active && sprite('snail', snail.x, snail.y, { sx: snail.dir * (1 + Math.sin(snail.t / 400) * 0.04), alpha: 0.95 })

  // ---- Blasen: Luftsprudler in der Felshöhle, Schatzkiste, ab und zu aus dem Burgfenster
  const bubbles = []
  const bubble = (x, y, r = rand(0.8, 1.8)) => bubbles.push({ x, y, r, vy: rand(0.018, 0.03) + r * 0.006, ph: rand(0, TAU) })
  let nextAir = 0
  const chest = { open: 0, next: rand(15000, 40000) }
  let nextCastle = rand(10000, 30000)
  function updateBubbles(dt, now) {
    if (now >= nextAir) {
      bubble(CAVE.x + rand(-2, 2), CAVE.y - 4, rand(0.7, 1.4))
      nextAir = now + rand(180, 520)
    }
    chest.next -= dt
    if (!chest.open && chest.next <= 0) chest.open = 1
    if (chest.open) {
      chest.open += dt
      if (chest.open > 300 && chest.open < 1500 && Math.random() < dt / 70) bubble(CHEST.x + rand(-6, 6), CHEST.y - 18, rand(1, 2.6))
      if (chest.open > 4000) Object.assign(chest, { open: 0, next: rand(25000, 60000) })
    }
    if (now >= nextCastle) {
      for (let i = 0; i < 3; i++) bubble(CASTLE_WINDOW.x + rand(-1, 1), CASTLE_WINDOW.y - i * 4, rand(0.8, 1.5))
      nextCastle = now + rand(15000, 40000)
    }
    for (const b of bubbles) {
      b.y -= b.vy * dt
      b.ph += dt * 0.006
      b.x += Math.sin(b.ph) * 0.012 * dt
    }
    for (let i = bubbles.length - 1; i >= 0; i--) if (bubbles[i].y < 3) bubbles.splice(i, 1)
  }
  function drawBubbles() {
    ctx.save()
    for (const b of bubbles) {
      ctx.globalAlpha = 0.75
      ctx.strokeStyle = '#e0f7ff'
      ctx.lineWidth = 0.7
      ctx.beginPath()
      ctx.arc(b.x, b.y, b.r, 0, TAU)
      ctx.stroke()
      ctx.globalAlpha = 0.9
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(b.x - b.r * 0.45, b.y - b.r * 0.55, 0.8, 0.8) // Glanzpunkt
    }
    ctx.restore()
  }

  // ---- Futter: Flocken sinken taumelnd herab; was niemand frisst, löst sich am Boden auf
  const FLAKE_COLORS = ['#f59e0b', '#d97706', '#fbbf24', '#b45309', '#ef4444']
  function updateFlakes(dt) {
    nextFeed -= dt
    if (nextFeed <= 0) {
      nextFeed = rand(150000, 360000)
      if (lamp > 0.5) {
        const cx = pick([40, 136, 232])
        for (let i = 0; i < 12; i++) {
          flakes.push({ x: cx + rand(-22, 22), y: rand(-8, 2), ph: rand(0, TAU), c: pick(FLAKE_COLORS), age: 0, delay: rand(0, 1200) })
        }
      }
    }
    for (const f of flakes) {
      if (f.delay > 0) {
        f.delay -= dt
        continue
      }
      f.ph += dt * 0.003
      if (f.y < SAND - 1) {
        f.y += 0.007 * dt
        f.x += Math.sin(f.ph) * 0.008 * dt
      } else f.age += dt
    }
    for (let i = flakes.length - 1; i >= 0; i--) if (flakes[i].age > 6000) flakes.splice(i, 1)
  }
  function drawFlakes() {
    for (const f of flakes) {
      if (f.delay > 0) continue
      ctx.globalAlpha = f.age ? 1 - f.age / 6000 : 1
      ctx.fillStyle = f.c
      ctx.fillRect(f.x - 0.8, f.y - 0.5, 1.6, 1.1)
    }
    ctx.globalAlpha = 1
  }

  // ---- Pflanzen wiegen sich: das Bild wird in waagrechte Streifen geschnitten, oben schwingen sie stärker
  function drawPlant(name, cx, bottom, t, seed) {
    const [fx, fy, fw, fh] = SPRITES[name]
    const STRIP = 2
    for (let y = 0; y < fh; y += STRIP) {
      const up = 1 - (y + STRIP / 2) / fh // 0 unten, 1 oben
      const dx = Math.sin(t / 1400 + seed + up * 1.8) * 2.4 * up * up
      const h = Math.min(STRIP, fh - y)
      ctx.drawImage(atlas, fx, fy + y, fw, h, cx - fw / 2 + dx, bottom - fh + y, fw, h)
    }
  }

  // ---- Licht: Glitzern an der Oberfläche und wandernde Lichtflecken
  function drawLight(t) {
    if (lamp <= 0.02) return
    ctx.save()
    ctx.globalCompositeOperation = 'lighter'
    for (let i = 0; i < 5; i++) {
      const x = ((t / (90 + i * 25) + i * 61) % (width + 60)) - 30
      const g = ctx.createLinearGradient(x, 0, x + 18, 90)
      g.addColorStop(0, `rgba(190,240,255,${0.07 * lamp})`)
      g.addColorStop(1, 'rgba(190,240,255,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x + 10, 0)
      ctx.lineTo(x + 30, 100)
      ctx.lineTo(x + 18, 100)
      ctx.closePath()
      ctx.fill()
    }
    // glitzernde Wellenlinie oben
    ctx.strokeStyle = `rgba(230,250,255,${0.35 * lamp})`
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = 0; x <= width; x += 4) {
      const y = 3 + Math.sin(x / 13 + t / 700) * 1.2 + Math.sin(x / 5 - t / 400) * 0.5
      if (x === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
    ctx.restore()
  }

  // ---- Nacht: dunkelblau abdunkeln, schwacher Mondschein von oben
  function drawNight() {
    const dark = 1 - lamp
    if (dark <= 0.01) return
    ctx.fillStyle = `rgba(3,8,32,${0.62 * dark})`
    ctx.fillRect(0, 0, width, height)
    const g = ctx.createLinearGradient(0, 0, 0, height)
    g.addColorStop(0, `rgba(120,150,220,${0.1 * dark})`)
    g.addColorStop(0.5, 'rgba(120,150,220,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, width, height)
  }

  // Anfangs schon gemischt, damit nicht alle Fische zugleich losschwimmen
  for (const f of [...cruisers, ...clowns, leader]) newTarget(f)
  for (const n of school) {
    n.x = leader.x + n.ox * leader.face
    n.y = leader.y + n.oy
  }

  let last = null
  const draw = (t) => {
    const dt = last == null ? 0 : clamp(t - last, 0, 200)
    last = t
    if (t - lampAt > 10000 || lampAt === 0) {
      lamp = lampLevel()
      lampAt = t || 1
    }

    for (const f of cruisers) {
      swim(f, dt)
      if (f.kind === 'puffer') updatePuffer(f, dt)
    }
    for (const c of clowns) swim(c, dt)
    updateSchool(dt)
    updateSeahorse(dt)
    updateJelly(dt)
    updateCrab(dt)
    updateSnail(dt)
    updateBubbles(dt, t)
    updateFlakes(dt)

    ctx.drawImage(background, 0, 0)
    drawLight(t)
    sprite(chest.open ? 'chestOpen' : 'chest', CHEST.x, CHEST.y, { ay: 1 })
    drawCrab()
    drawFlakes()
    drawJelly(0.85)
    drawSeahorse()
    for (const c of clowns) drawFish(c)
    for (const f of cruisers) (f.kind === 'puffer' ? drawPuffer(f) : drawFish(f))
    for (const n of school) sprite('neon', n.x, n.y + Math.sin(n.phase * 0.3) * 0.5, { sx: n.face * (1 + Math.sin(n.phase) * 0.06) })
    for (const [name, cx, bottom] of PLANTS) drawPlant(name, cx, bottom, t, cx)
    drawBubbles()
    drawNight()
    // nachts leuchten Qualle und Neons ein wenig
    if (lamp < 0.9) {
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      drawJelly(0.35 * (1 - lamp))
      for (const n of school) sprite('neon', n.x, n.y, { sx: n.face, alpha: 0.4 * (1 - lamp) })
      ctx.restore()
    }
    drawSnail()
  }
  draw.state = () => ({ cruisers, clowns, leader, school, crab, jelly, snail, flakes, bubbles, chest, lamp }) // für Tests
  return draw
}
