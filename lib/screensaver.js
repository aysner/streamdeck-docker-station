import { createCanvas } from '@napi-rs/canvas'
import { FONT, KEY_SIZE } from './render.js'
import { koala } from './koala.js' // eigenständiger Effekt in eigener Datei
import { winter } from './winter.js' // eigenständiger Effekt in eigener Datei
import { cat } from './cat.js' // eigenständiger Effekt in eigener Datei (Katze im Wohnzimmer)
import { aquarium } from './aquarium.js' // eigenständiger Effekt in eigener Datei

import fs from 'node:fs'

export const EFFECTS = ['matrix', 'clock', 'aquarium', 'cat', 'koala', 'winter', 'snow', 'snake']

const rand = (min, max) => min + Math.random() * (max - min)
const pick = (list) => list[Math.floor(Math.random() * list.length)]

/**
 * Reihenfolge für 'random': alle Effekte gemischt, jeder einmal pro Durchgang,
 * und nie derselbe zweimal direkt hintereinander.
 */
export function effectPlaylist(available = () => EFFECTS) {
  let queue = []
  return {
    next(current) {
      const allowed = available()
      queue = queue.filter((e) => allowed.includes(e)) // falls inzwischen Effekte abgeschaltet wurden
      if (!queue.length) {
        queue = [...allowed].sort(() => Math.random() - 0.5)
        if (queue[0] === current && queue.length > 1) queue.push(queue.shift())
      }
      return queue.shift()
    },
  }
}

/** Hilft Effekten, die mit vergangener Zeit statt mit Bildern rechnen (gleiches Tempo bei jeder Bildrate). */
function clockFrom() {
  let last = 0
  return (t) => {
    const dt = Math.min(t - last, 500)
    last = t
    return dt
  }
}

const COLUMNS = 3
const ROWS = 2
// Gedachter Abstand zwischen den Tasten: Bewegungen laufen „hinter“ den Lücken weiter,
// dadurch wirken die 6 Tasten wie Fenster auf ein gemeinsames Bild.
const GAP = 16

function panelLayout() {
  const cells = []
  for (let i = 0; i < COLUMNS * ROWS; i++) {
    cells.push({ x: (i % COLUMNS) * (KEY_SIZE + GAP), y: Math.floor(i / COLUMNS) * (KEY_SIZE + GAP) })
  }
  return {
    width: COLUMNS * KEY_SIZE + (COLUMNS - 1) * GAP,
    height: ROWS * KEY_SIZE + (ROWS - 1) * GAP,
    cells,
  }
}

// Jeder Effekt bekommt einen Zeichenkontext für das ganze Panel und liefert eine
// Funktion, die das Bild für Zeitpunkt t (ms seit Start) zeichnet.
const FACTORIES = {
  koala,
  winter,
  cat,
  aquarium,

  // Fallende Hex-Ziffern mit nachleuchtender Spur.
  matrix(ctx, { width, height }) {
    const size = 12
    const glyphs = '0123456789ABCDEF{}<>/$#=+*'
    const drops = Array.from({ length: Math.ceil(width / size) }, () => ({
      y: -Math.random() * height,
      speed: 0.03 + Math.random() * 0.05, // px pro ms
    }))
    const glyph = () => glyphs[Math.floor(Math.random() * glyphs.length)]
    let last = 0
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    return (t) => {
      const dt = Math.min(t - last, 500)
      last = t
      // Ausblenden abhängig von der vergangenen Zeit, damit die Spur bei jeder Bildrate gleich lang ist.
      ctx.fillStyle = `rgba(0, 0, 0, ${1 - Math.pow(0.5, dt / 300)})`
      ctx.fillRect(0, 0, width, height)
      ctx.font = `bold ${size}px ${FONT}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      drops.forEach((drop, i) => {
        const x = i * size + size / 2
        const from = Math.ceil(drop.y / size) * size
        drop.y += drop.speed * dt
        // Alle Felder zeichnen, die seit dem letzten Bild überquert wurden – sonst Lücken bei wenig FPS.
        for (let y = from; y <= drop.y; y += size) {
          ctx.fillStyle = y + size > drop.y ? '#d9ffd9' : '#22c55e'
          ctx.fillText(glyph(), x, y)
        }
        if (drop.y > height + size * 6) {
          drop.y = -Math.random() * height * 0.6
          drop.speed = 0.03 + Math.random() * 0.05
        }
      })
    }
  },

  // Oben HH : MM, unten Wochentag, Tag, Monat – eine Angabe pro Taste.
  clock(ctx, { width, height, cells }) {
    const weekday = new Intl.DateTimeFormat('de-DE', { weekday: 'short' })
    const month = new Intl.DateTimeFormat('de-DE', { month: 'short' })
    return () => {
      const now = new Date()
      const items = [
        [String(now.getHours()).padStart(2, '0'), 46, '#e5e7eb'],
        [':', 46, '#60a5fa'],
        [String(now.getMinutes()).padStart(2, '0'), 46, '#e5e7eb'],
        [weekday.format(now).replace('.', ''), 26, '#9ca3af'],
        [`${now.getDate()}.`, 30, '#9ca3af'],
        [month.format(now).replace('.', ''), 26, '#9ca3af'],
      ]
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, width, height)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      items.forEach(([text, size, color], i) => {
        ctx.font = `bold ${size}px ${FONT}`
        ctx.fillStyle = color
        ctx.fillText(text, cells[i].x + KEY_SIZE / 2, cells[i].y + KEY_SIZE / 2 + 2)
      })
    }
  },

  // Schneeflocken fallen über alle Tasten, unten bleibt Schnee liegen. Ist es zu viel, taut er langsam weg.
  snow(ctx, { width, height }) {
    const sky = ctx.createLinearGradient(0, 0, 0, height)
    sky.addColorStop(0, '#070d1c')
    sky.addColorStop(1, '#1b2742')
    const pile = new Float32Array(width) // Schneehöhe je Pixelspalte
    const newFlake = (anywhere) => ({
      x: rand(0, width),
      y: anywhere ? rand(-height, height) : rand(-20, -3),
      r: rand(0.7, 2.2),
      phase: rand(0, 6),
    })
    const flakes = Array.from({ length: 110 }, () => newFlake(true))
    const tick = clockFrom()
    let melting = false

    return (t) => {
      const dt = tick(t)
      ctx.fillStyle = sky
      ctx.fillRect(0, 0, width, height)
      const wind = Math.sin(t / 7000) * 0.006

      for (const f of flakes) {
        f.y += (0.01 + f.r * 0.008) * dt
        f.x = (f.x + (Math.sin(t / 1400 + f.phase) * 0.01 + wind) * dt + width) % width
        const col = Math.min(width - 1, Math.max(0, Math.round(f.x)))
        if (!melting && f.y + f.r >= height - pile[col]) {
          // Landet: rutscht in die niedrigere Nachbarspalte, das ergibt natürliche Hügel.
          let c = col
          for (const n of [col - 1, col + 1]) if (n >= 0 && n < width && pile[n] < pile[c] - 1) c = n
          for (let dx = -2; dx <= 2; dx++) {
            const n = c + dx
            if (n >= 0 && n < width) pile[n] += f.r * 0.8 * (1 - Math.abs(dx) / 3)
          }
          Object.assign(f, newFlake(false))
          continue
        }
        if (f.y > height + 4) Object.assign(f, newFlake(false))
        ctx.fillStyle = `rgba(240, 246, 255, ${0.45 + f.r * 0.25})`
        ctx.beginPath()
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
        ctx.fill()
      }

      // Schneedecke glätten (zu steile Kanten rutschen ab)
      for (let i = 0; i < width - 1; i++) {
        const d = pile[i] - pile[i + 1]
        if (Math.abs(d) > 1.5) {
          pile[i] -= d * 0.25
          pile[i + 1] += d * 0.25
        }
      }
      let sum = 0
      let max = 0
      for (const h of pile) {
        sum += h
        if (h > max) max = h
      }
      if (sum / width > 34) melting = true
      if (melting) {
        for (let i = 0; i < width; i++) pile[i] = Math.max(0, pile[i] - 0.004 * dt)
        if (max <= 0) melting = false
      }

      ctx.fillStyle = '#eaf2ff'
      ctx.beginPath()
      ctx.moveTo(0, height)
      for (let i = 0; i < width; i++) ctx.lineTo(i, height - pile[i])
      ctx.lineTo(width, height)
      ctx.closePath()
      ctx.fill()
    }
  },

  // Snake, die sich selbst spielt: sucht per Breitensuche den Weg zum Futter, kriecht auch „hinter“ den Lücken.
  snake(ctx, { width, height, cells }) {
    const CELL = 8
    const STEP_MS = 90
    const cols = Math.floor(width / CELL)
    const rows = Math.floor(height / CELL)
    // Futter nur auf sichtbare Felder legen, nie in die Lücken zwischen den Tasten.
    const visible = []
    for (let i = 0; i < cols * rows; i++) {
      const px = (i % cols) * CELL
      const py = Math.floor(i / cols) * CELL
      if (cells.some((c) => px >= c.x && px + CELL <= c.x + KEY_SIZE && py >= c.y && py + CELL <= c.y + KEY_SIZE)) visible.push(i)
    }
    const neighbors = (i) => {
      const x = i % cols
      const y = Math.floor(i / cols)
      const out = []
      if (x > 0) out.push(i - 1)
      if (x < cols - 1) out.push(i + 1)
      if (y > 0) out.push(i - cols)
      if (y < rows - 1) out.push(i + cols)
      return out
    }
    // Erster Schritt auf dem kürzesten Weg von `from` nach `to`, oder null.
    function firstStep(from, to, blocked) {
      const prev = new Map([[from, -1]])
      const queue = [from]
      for (let q = 0; q < queue.length; q++) {
        const cur = queue[q]
        if (cur === to) {
          let s = cur
          while (prev.get(s) !== from) s = prev.get(s)
          return s
        }
        for (const n of neighbors(cur)) {
          if (!prev.has(n) && !blocked.has(n)) {
            prev.set(n, cur)
            queue.push(n)
          }
        }
      }
      return null
    }
    function freeArea(from, blocked) {
      const seen = new Set([from])
      const stack = [from]
      while (stack.length) {
        for (const n of neighbors(stack.pop())) {
          if (seen.has(n) || blocked.has(n)) continue
          seen.add(n)
          stack.push(n)
        }
      }
      return seen.size
    }

    let body
    let food
    let deadUntil = 0
    let lastStep = 0
    function placeFood() {
      const occupied = new Set(body)
      food = pick(visible.filter((i) => !occupied.has(i)))
    }
    function reset() {
      const y = 5
      body = [6, 5, 4, 3].map((x) => y * cols + x) // Kopf zuerst
      placeFood()
    }
    function choose() {
      const head = body[0]
      const blocked = new Set(body.slice(0, -1)) // das Schwanzende rückt im selben Schritt weiter
      const step = firstStep(head, food, blocked)
      // Nur zum Futter, wenn danach genug Platz bleibt – sonst sperrt sie sich selbst ein.
      if (step !== null && freeArea(step, new Set([...blocked, head])) >= body.length) return step
      let best = null
      let bestArea = 0
      for (const n of neighbors(head)) {
        if (blocked.has(n)) continue
        const area = freeArea(n, new Set([...blocked, head]))
        if (area > bestArea) [best, bestArea] = [n, area]
      }
      return best
    }

    reset()
    return (t) => {
      if (t - lastStep > 1000) lastStep = t - STEP_MS
      while (t - lastStep >= STEP_MS) {
        lastStep += STEP_MS
        if (deadUntil) {
          if (t >= deadUntil) {
            deadUntil = 0
            reset()
          }
          continue
        }
        const n = choose()
        if (n === null) {
          deadUntil = t + 1500 // kurz rot aufleuchten, dann neue Runde
          continue
        }
        body.unshift(n)
        if (n === food) {
          if (body.length >= 160) deadUntil = t + 1500
          else placeFood()
        } else {
          body.pop()
        }
      }

      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, width, height)
      // Futter
      const fx = (food % cols) * CELL + CELL / 2
      const fy = Math.floor(food / cols) * CELL + CELL / 2
      ctx.fillStyle = '#ef4444'
      ctx.beginPath()
      ctx.arc(fx, fy + 0.5, 3.2, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#4ade80'
      ctx.fillRect(fx, fy - 4, 2, 2)
      // Schlange: Kopf hellgrün, zum Schwanz hin dunkler
      body.forEach((i, k) => {
        const light = deadUntil ? 50 : 62 - (k / body.length) * 30
        ctx.fillStyle = deadUntil ? `hsl(0 75% ${light}%)` : `hsl(${95 - (k / body.length) * 25} 70% ${light}%)`
        ctx.fillRect((i % cols) * CELL + 1, Math.floor(i / cols) * CELL + 1, CELL - 2, CELL - 2)
      })
    }
  },
}

// ---- Plugins: zusätzliche Effekte aus plugins/<ordner>/index.js (das Programm läuft auch ohne).
// Ein Plugin exportiert (default) { name, label?, effect(ctx, layout, options) } – dieselbe Schnittstelle wie die
// eingebauten Effekte: effect() bekommt den Zeichenkontext für das ganze Panel (272 × 176, Tasten bei x 0/96/192,
// y 0/96, je 80 px) und liefert draw(t) (t = ms seit Start), optional mit draw.leave() und draw.done().
// Der Name ist danach ein Effekt wie jeder andere (config.json screensaver.effect/disabled, --effect, random).
export const PLUGINS = [] // { name, label, dir }
const PLUGIN_DIR = new URL('../plugins/', import.meta.url)
const NAME_RE = /^[a-z][a-z0-9-]*$/

async function loadPlugins() {
  let dirs = []
  try {
    dirs = fs.readdirSync(PLUGIN_DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.'))
  } catch {
    return // kein plugins-Ordner: nichts zu laden
  }
  for (const dir of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
    const entry = new URL(`${dir.name}/index.js`, PLUGIN_DIR)
    if (!fs.existsSync(entry)) continue
    try {
      const mod = await import(entry)
      const plugin = mod.default ?? mod
      if (!NAME_RE.test(plugin?.name ?? '')) throw new Error('name fehlt oder ungültig (a–z, 0–9, -)')
      if (typeof plugin.effect !== 'function') throw new Error('effect(ctx, layout, options) fehlt')
      if (EFFECTS.includes(plugin.name)) throw new Error(`Effekt "${plugin.name}" gibt es schon`)
      FACTORIES[plugin.name] = plugin.effect
      EFFECTS.push(plugin.name)
      PLUGINS.push({ name: plugin.name, label: plugin.label ?? plugin.name, dir: dir.name })
    } catch (err) {
      console.error(`Plugin plugins/${dir.name} nicht geladen: ${err.message}`)
    }
  }
}
await loadPlugins()

// Beim Verlassen aufgehobene Effekte (siehe createScreensaver), je Effekt und Vorführung einer
const parked = new Map()

/** Aufgehobene Effekte verwerfen: der nächste Schoner beginnt frisch. */
export function discardParked() {
  parked.clear()
}

/**
 * effect: Name aus EFFECTS oder 'random'.
 * options.catCalm(): 1–3, wie gemütlich die Katze ist (Getter, damit Änderungen sofort wirken).
 * Effekte mit Abgang (die Katze) laufen nach leave() noch weiter: ohne eigenen Hintergrund über den
 * Tastenbildern, bis done wahr ist. Bei allen anderen liefert leave() false, sie enden sofort.
 * Ausnahme: meldet der Effekt draw.stay() (die Katze schläft), endet er sofort, bleibt aber wie er ist
 * aufgehoben – der nächste Schoner mit demselben Effekt macht genau dort weiter (sie schläft noch).
 */
export function createScreensaver(effect, options = {}) {
  const name = effect === 'random' ? pick(EFFECTS) : effect
  const layout = panelLayout()
  // Mitbewohner-Katze (freie Tasten) und Bildschirmschoner-Katze sind getrennte Tiere
  const key = `${name}|${options.demo ? 'demo' : ''}|${options.companion ? 'companion' : ''}`
  const kept = parked.get(key)
  parked.delete(key)
  const canvas = kept?.canvas ?? createCanvas(layout.width, layout.height)
  const ctx = canvas.getContext('2d')
  const effectDraw = kept?.draw ?? FACTORIES[name](ctx, layout, options)
  // Die Zeit läuft dort weiter, wo sie aufgehört hat (die Effekte rechnen mit t − letztes t)
  const t0 = kept ? kept.t + 50 : 0
  let lastT = t0
  const draw = (t) => effectDraw((lastT = t0 + t))
  const keys = layout.cells.map(() => createCanvas(KEY_SIZE, KEY_SIZE))
  return {
    name,
    /**
     * Zeichnet Zeitpunkt t und liefert die 6 Tastenbilder als RGBA.
     * under: optional 6 Canvases, über die gezeichnet wird (beim Abgang die normalen Tastenbilder).
     */
    frame(t, under) {
      draw(t)
      return layout.cells.map((c, i) => {
        if (!under) return ctx.getImageData(c.x, c.y, KEY_SIZE, KEY_SIZE).data
        const k = keys[i].getContext('2d')
        k.clearRect(0, 0, KEY_SIZE, KEY_SIZE)
        k.drawImage(under[i], 0, 0)
        k.drawImage(canvas, -c.x, -c.y)
        return k.getImageData(0, 0, KEY_SIZE, KEY_SIZE).data
      })
    },
    /** Nur weiterlaufen lassen, ohne Bilder herauszuholen (die Katze ist gerade nirgends zu sehen) */
    tick(t) {
      draw(t)
    },
    /** Wie frame(), aber als einzelne Canvases (für die PNG-Vorschau). */
    keyCanvases(t) {
      draw(t)
      return layout.cells.map((c) => {
        const key = createCanvas(KEY_SIZE, KEY_SIZE)
        key.getContext('2d').drawImage(canvas, -c.x, -c.y)
        return key
      })
    },
    /**
     * Abgang einleiten; true, wenn der Effekt noch etwas zeigt (dann bis done weiterzeichnen).
     * park: false – will der Effekt bleiben (schlafende Katze), wird er nicht für später zurückgelegt
     * (der Aufrufer behält ihn selbst, z. B. die gemeinsame Katze im Dienst).
     */
    leave({ park = true } = {}) {
      if (effectDraw.stay?.()) {
        if (park) parked.set(key, { canvas, draw: effectDraw, t: lastT })
        return false
      }
      if (!effectDraw.leave) return false
      effectDraw.leave()
      return true
    },
    get done() {
      return effectDraw.done?.() ?? true
    },
    /** Die Zeichenfunktion des Effekts selbst (für Abfragen wie moving() bei der Katze) */
    effect: effectDraw,
    /** Katze: 'room' (Wohnung, Bildschirmschoner) oder 'companion' (freie Tasten) */
    setMode(mode) {
      effectDraw.setMode?.(mode)
    },
  }
}
