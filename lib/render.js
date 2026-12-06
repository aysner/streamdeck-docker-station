import fs from 'node:fs'
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'

export const KEY_SIZE = 80 // Stream Deck Mini: 80 × 80 px pro Taste

// Schmale Schrift, damit Projektnamen auf 80 px passen. Fällt auf normale Schriften zurück.
const CONDENSED = '/usr/share/fonts/TTF/DejaVuSansCondensed-Bold.ttf'
if (fs.existsSync(CONDENSED)) GlobalFonts.registerFromPath(CONDENSED, 'Key Condensed')
export const FONT = '"Key Condensed", "DejaVu Sans", "Adwaita Sans", sans-serif'

const THEMES = {
  empty: { bg: '#000000' },
  stopped: { bg: '#000000', fg: '#d5dae1', sub: '#8d97a5', accent: '#8d97a5' }, // aus: schwarz
  running: { bg: '#15803d', fg: '#ffffff', sub: '#dcfce7', accent: '#ffffff' },
  partial: { bg: '#f97316', fg: '#ffffff', sub: '#fff7ed', accent: '#ffffff' }, // kräftiges Orange (dunkleres wirkt am Display braun)
  busy: { bg: '#000000', fg: '#ffffff', sub: '#a3a3a3', accent: '#22c55e' }, // startet/stoppt: schwarz, Ladering
  error: { bg: '#b91c1c', fg: '#ffffff', sub: '#fee2e2', accent: '#ffffff' },
}
export const SPINNER_STEPS = 24 // Ladering: so viele Stellungen je Umdrehung
export const REVEAL_MS = 650 // Übergang in den grünen Zustand und wieder heraus
export const MORPH_MS = 450 // Symbol wechselt (▶ ↔ Ladering)

/** Text so groß wie möglich, notfalls gekürzt, damit er in maxWidth passt. */
function fitText(ctx, text, maxWidth, sizes) {
  for (const size of sizes) {
    ctx.font = `bold ${size}px ${FONT}`
    if (ctx.measureText(text).width <= maxWidth) return text
  }
  let t = text
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1)
  return `${t}…`
}

// Zu lange Namen laufen durch (statt „…“), wenn die Ansicht view.scroll mitbringt (siehe withScroll):
// kurz stehen, langsam bis zum Ende, kurz stehen, zurück.
const SCROLL_PAUSE_MS = 1500
const SCROLL_SPEED = 0.025 // px/ms: ein Pixel je Bild bei 40 ms
const measure = createCanvas(1, 1).getContext('2d')
// Welche Zeilen durchlaufen dürfen: [Breite, Schriftgrößen] je Feld und Tastenart
const SCROLL_FIELDS = {
  back: { name: [KEY_SIZE - 8, [12, 11, 10]] },
  stat: { sub: [KEY_SIZE - 6, [12, 11, 10]] },
  key: { name: [KEY_SIZE - 8, [16, 14, 12, 11]], tag: [KEY_SIZE - 6, [10, 9, 8]] },
}
const scrollFields = (view) =>
  SCROLL_FIELDS[view.kind] ?? (['page', 'empty'].includes(view.kind) ? null : SCROLL_FIELDS.key)

/** Um wie viele Pixel der Text auch in der kleinsten Größe zu breit ist (0: passt). */
function overflowOf(text, maxWidth, sizes) {
  for (const size of sizes) {
    measure.font = `bold ${size}px ${FONT}`
    if (measure.measureText(text).width <= maxWidth) return 0
  }
  return Math.ceil(measure.measureText(text).width - maxWidth)
}

function marquee(over, t) {
  const travel = over / SCROLL_SPEED
  let p = t % (2 * (SCROLL_PAUSE_MS + travel))
  if (p < SCROLL_PAUSE_MS) return 0
  p -= SCROLL_PAUSE_MS
  if (p < travel) return Math.round(p * SCROLL_SPEED)
  p -= travel
  if (p < SCROLL_PAUSE_MS) return over
  return Math.round(over - (p - SCROLL_PAUSE_MS) * SCROLL_SPEED)
}

/**
 * Ansicht mit Laufschrift-Versatz für zu lange Namen zum Zeitpunkt t (ms); ohne solche Namen dieselbe Ansicht.
 * Der Versatz ist ganzzahlig, die Ansicht ändert sich also nur, wenn sich wirklich etwas bewegt.
 */
export function withScroll(view, t) {
  const fields = scrollFields(view)
  if (!fields) return view
  let scroll = null
  for (const [field, [width, sizes]] of Object.entries(fields)) {
    if (!view[field]) continue
    const over = overflowOf(view[field], width, sizes)
    if (over > 0) (scroll ??= {})[field] = marquee(over, t)
  }
  return scroll ? { ...view, scroll } : view
}

/** Eine Zeile zentriert; ist sie zu lang und hat einen Laufschrift-Versatz, läuft sie durch, sonst „…“. */
function fillLine(ctx, text, maxWidth, sizes, y, offset) {
  if (offset == null) return ctx.fillText(fitText(ctx, text, maxWidth, sizes), KEY_SIZE / 2, y)
  const fitted = fitText(ctx, text, maxWidth, sizes) // setzt auch die Schrift (kleinste Größe, wenn zu lang)
  if (fitted === text) return ctx.fillText(text, KEY_SIZE / 2, y)
  const left = (KEY_SIZE - maxWidth) / 2
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, 0, maxWidth, KEY_SIZE)
  ctx.clip()
  ctx.textAlign = 'left'
  ctx.fillText(text, left - offset, y)
  ctx.restore()
}

function drawIcon(ctx, view, color) {
  const cx = KEY_SIZE / 2
  const cy = view.tag ? 46 : 42 // mit Projektzeile (tag) etwas tiefer und kleiner
  const s = (view.iconScale ?? 1) * (view.tag ? 0.8 : 1)
  if (s <= 0.01) return
  ctx.save()
  if (s !== 1) {
    ctx.translate(cx, cy)
    ctx.scale(s, s)
    ctx.translate(-cx, -cy)
  }
  drawIconShape(ctx, view, color, cx, cy)
  ctx.restore()
}

function drawIconShape(ctx, view, color, cx, cy) {
  ctx.fillStyle = color
  ctx.strokeStyle = color
  if (view.icon === 'start') {
    // Dreieck: „drücken zum Starten“
    ctx.beginPath()
    ctx.moveTo(cx - 8, cy - 11)
    ctx.lineTo(cx + 12, cy)
    ctx.lineTo(cx - 8, cy + 11)
    ctx.closePath()
    ctx.fill()
  } else if (view.icon === 'stop') {
    // Quadrat: „drücken zum Stoppen“
    ctx.fillRect(cx - 9, cy - 9, 18, 18)
  } else if (view.icon === 'spinner') {
    // Ladering: schwacher Kreis, darauf ein umlaufender Bogen, der wächst und schrumpft
    const k = view.frame % SPINNER_STEPS
    const a = (k / SPINNER_STEPS) * Math.PI * 2 - Math.PI / 2
    const len = Math.PI * (0.5 + 0.7 * (0.5 + 0.5 * Math.sin((view.frame / SPINNER_STEPS) * Math.PI * 2 * 0.75)))
    ctx.lineWidth = 4
    ctx.lineCap = 'round'
    ctx.globalAlpha = 0.18
    ctx.beginPath()
    ctx.arc(cx, cy, 12, 0, Math.PI * 2)
    ctx.stroke()
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.arc(cx, cy, 12, a, a + len)
    ctx.stroke()
  } else if (view.icon === 'restart') {
    // Kreispfeil: „drücken zum Neustarten“
    ctx.lineWidth = 3.5
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.arc(cx, cy, 10, -Math.PI * 0.35, Math.PI * 1.45)
    ctx.stroke()
    const a = -Math.PI * 0.35
    const tx = cx + 10 * Math.cos(a)
    const ty = cy + 10 * Math.sin(a)
    ctx.beginPath()
    ctx.moveTo(tx + 5, ty - 4)
    ctx.lineTo(tx + 1, ty + 6)
    ctx.lineTo(tx - 6, ty - 2)
    ctx.closePath()
    ctx.fill()
  } else if (view.icon === 'error') {
    ctx.font = `bold 26px ${FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('!', cx, cy + 1)
  }
}

/**
 * view: { kind, name?, text?, icon?, frame? }
 * kind bestimmt die Farben, icon das Symbol in der Mitte.
 */
export function drawKey(view) {
  const canvas = drawKeyBase(view)
  if (view.hold > 0) {
    // Taste gehalten: Balken am unteren Rand füllt sich bis zum langen Druck, ggf. danach ein zweiter
    // (andere Farbe) bis zum doppelt langen; darüber, was beim Loslassen passiert (holdLabel)
    const ctx = canvas.getContext('2d')
    const strip = view.holdLabel ? 17 : 7
    ctx.fillStyle = 'rgba(0,0,0,0.8)'
    ctx.fillRect(0, KEY_SIZE - strip, KEY_SIZE, strip)
    ctx.fillStyle = '#38bdf8'
    ctx.fillRect(0, KEY_SIZE - 5, Math.round(KEY_SIZE * view.hold), 5)
    if (view.hold2 > 0) {
      ctx.fillStyle = '#f59e0b'
      ctx.fillRect(0, KEY_SIZE - 5, Math.round(KEY_SIZE * view.hold2), 5)
    }
    if (view.holdLabel) {
      ctx.fillStyle = view.holdLabel === 'Shell' ? '#fbbf24' : '#7dd3fc'
      ctx.font = `bold 10px ${FONT}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'alphabetic'
      ctx.fillText(view.holdLabel, KEY_SIZE / 2, KEY_SIZE - 7)
    }
  }
  return canvas
}

function drawKeyBase(view) {
  const canvas = createCanvas(KEY_SIZE, KEY_SIZE)
  const ctx = canvas.getContext('2d')
  // Übergänge (view.prev = alter Zustand, view.reveal = 0 … 1):
  //   grow:   der neue Zustand wächst als Kreis aus der Mitte über den alten (Laden → grün)
  //   shrink: der alte zieht sich als Kreis in die Mitte zusammen (grün → Laden)
  //   morph:  gleicher Hintergrund, das alte Symbol schrumpft weg, das neue wächst federnd heraus (▶ ↔ Ladering)
  if (view.prev && view.reveal != null) {
    const ease = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2)
    const k = ease(view.reveal)
    const next = { ...view, prev: null, reveal: null, transition: null }
    const mode = view.transition ?? 'grow'
    if (mode === 'zoom') {
      // Detailseite: hinein (slideDir 1) wächst der alte Inhalt und verblasst, der neue kommt klein aus der Mitte;
      // heraus (slideDir -1) umgekehrt
      const inward = (view.slideDir ?? 1) > 0
      const scaled = (img, scale, alpha) => {
        if (alpha <= 0.01) return
        ctx.save()
        ctx.globalAlpha = Math.min(1, alpha)
        ctx.translate(KEY_SIZE / 2, KEY_SIZE / 2)
        ctx.scale(scale, scale)
        ctx.drawImage(img, -KEY_SIZE / 2, -KEY_SIZE / 2)
        ctx.restore()
      }
      ctx.fillStyle = '#000000'
      ctx.fillRect(0, 0, KEY_SIZE, KEY_SIZE)
      const out = Math.min(1, k / 0.6) // der alte Inhalt ist nach 60 % weg
      const inn = Math.max(0, (k - 0.25) / 0.75) // der neue beginnt nach 25 %
      scaled(drawKey(view.prev), inward ? 1 + 0.5 * out : 1 - 0.6 * out, 1 - out)
      scaled(drawKey(next), inward ? 0.4 + 0.6 * inn : 1.5 - 0.5 * inn, inn)
      return canvas
    }
    if (mode === 'slide') {
      // Seitenwechsel: die alte Taste schiebt sich nach links hinaus, die neue kommt von rechts
      const dir = view.slideDir ?? 1
      ctx.drawImage(drawKey(view.prev), -k * KEY_SIZE * dir, 0)
      ctx.drawImage(drawKey(next), (1 - k) * KEY_SIZE * dir, 0)
      return canvas
    }
    if (mode === 'morph') {
      const out = Math.min(1, view.reveal / 0.55) // altes Symbol: erste gute Hälfte
      const inn = Math.max(0, (view.reveal - 0.35) / 0.65) // neues Symbol: überlappend danach
      const back = (x) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2 // leichtes Überschwingen
      ctx.drawImage(drawKey({ ...next, iconScale: inn > 0 ? back(inn) : 0 }), 0, 0)
      if (out < 1) {
        ctx.globalAlpha = 1 - ease(out)
        ctx.drawImage(drawKey({ ...view.prev, iconScale: 1 - ease(out) * 0.7, text: '' }), 0, 0)
        ctx.globalAlpha = 1
      }
      return canvas
    }
    const [under, over, r] = mode === 'shrink' ? [next, view.prev, (1 - k) * 60] : [view.prev, next, k * 60]
    ctx.drawImage(drawKey(under), 0, 0)
    ctx.save()
    ctx.beginPath()
    ctx.arc(KEY_SIZE / 2, 42, r, 0, Math.PI * 2)
    ctx.clip()
    ctx.drawImage(drawKey(over), 0, 0)
    ctx.restore()
    if (k < 1 && r > 0.5) {
      ctx.strokeStyle = `rgba(187,247,208,${0.9 * Math.min(1 - k, mode === 'shrink' ? k * 3 : 1)})` // heller Rand der Welle
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.arc(KEY_SIZE / 2, 42, r, 0, Math.PI * 2)
      ctx.stroke()
    }
    return canvas
  }
  if (view.kind === 'page') return drawPageKey(ctx, view, canvas)
  if (view.kind === 'stat') return drawStatKey(ctx, view, canvas)
  if (view.kind === 'back') return drawBackKey(ctx, view, canvas)
  const theme = THEMES[view.kind] ?? THEMES.empty
  ctx.fillStyle = theme.bg
  ctx.fillRect(0, 0, KEY_SIZE, KEY_SIZE)
  if (view.kind === 'empty') return canvas

  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = theme.fg
  fillLine(ctx, view.name, KEY_SIZE - 8, [16, 14, 12, 11], 19, view.scroll?.name)

  if (view.tag) {
    ctx.fillStyle = theme.sub
    fillLine(ctx, view.tag, KEY_SIZE - 6, [10, 9, 8], 31, view.scroll?.tag)
  }
  if (view.note) drawNote(ctx, view.note, theme.fg, view.tag ? 2 : 3, view.tag ? 42 : 34)
  else drawIcon(ctx, view, theme.accent)

  if (view.text) {
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = theme.sub
    ctx.fillText(fitText(ctx, view.text, KEY_SIZE - 6, [13, 12, 11, 10]), KEY_SIZE / 2, 73)
  }
  return canvas
}

/**
 * Blättertaste (rechts unten): „Seite“, groß die Nummer „2/3“, darunter je Seite ein Punkt –
 * der aktuelle hell und größer, Seiten mit laufenden Projekten grün, startende/stoppende gelb.
 * view: { kind: 'page', page, pages, marks: ['run' | 'busy' | 'error' | null je Seite], push: 0 … 1 (kurzes Aufleuchten) }
 */
function drawPageKey(ctx, view, canvas) {
  const { page, pages, marks = [], push = 0 } = view
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, KEY_SIZE, KEY_SIZE)
  if (push > 0) {
    ctx.fillStyle = `rgba(255,255,255,${0.18 * push})`
    ctx.fillRect(0, 0, KEY_SIZE, KEY_SIZE)
  }
  const single = pages <= 1
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = view.saverOff ? '#fbbf24' : single ? '#52525b' : '#a1a1aa'
  ctx.font = `bold 12px ${FONT}`
  // Bildschirmschoner von Hand pausiert: statt „Seite“ ein Hinweis
  ctx.fillText(view.saverOff ? 'Schoner aus' : 'Seite', KEY_SIZE / 2, 17)
  ctx.fillStyle = single ? '#71717a' : '#ffffff'
  ctx.font = `bold 24px ${FONT}`
  ctx.fillText(`${page + 1}/${pages}`, KEY_SIZE / 2, 46)
  if (!single) {
    // Pfeil: „weiter“
    ctx.fillStyle = '#a1a1aa'
    ctx.beginPath()
    ctx.moveTo(KEY_SIZE - 9, 37)
    ctx.lineTo(KEY_SIZE - 4, 41)
    ctx.lineTo(KEY_SIZE - 9, 45)
    ctx.closePath()
    ctx.fill()
  }
  // Punkte je Seite (bei vielen Seiten enger)
  const gap = Math.min(11, (KEY_SIZE - 14) / Math.max(1, pages - 1))
  const x0 = KEY_SIZE / 2 - (gap * (pages - 1)) / 2
  for (let p = 0; p < pages; p++) {
    const mark = marks[p]
    const color = mark === 'error' ? '#ef4444' : mark === 'busy' ? '#facc15' : mark === 'run' ? '#22c55e' : p === page ? '#ffffff' : '#52525b'
    ctx.fillStyle = color
    if (p === pages - 1 && view.stats) {
      // letzte Seite (Docker-Übersicht): kleines Balkendiagramm statt Punkt
      const x = x0 + p * gap
      const u = p === page ? 1.3 : 1
      for (const [dx, h] of [[-3, 4], [-0.5, 7], [2, 5]]) ctx.fillRect(x + dx * u - u, 66 - h * u, 2 * u, h * u)
      continue
    }
    ctx.beginPath()
    ctx.arc(x0 + p * gap, 63, p === page ? 3.6 : 2.4, 0, Math.PI * 2)
    ctx.fill()
    if (p === page && mark) {
      ctx.strokeStyle = '#ffffff' // aktuelle Seite mit Markierung: weißer Ring
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.arc(x0 + p * gap, 63, 5, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  return canvas
}

/** Kurzer Text (z. B. letzte Logzeile) in bis zu drei kleinen Zeilen statt des Symbols */
function drawNote(ctx, note, color, maxLines = 3, y0 = 34) {
  ctx.font = `bold 10px ${FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = color
  const width = KEY_SIZE - 6
  const lines = []
  let line = ''
  for (const word of note.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word
    if (ctx.measureText(next).width <= width || !line) line = next
    else {
      lines.push(line)
      line = word
    }
    if (lines.length === maxLines) break
  }
  if (lines.length < maxLines && line) lines.push(line)
  lines.slice(0, maxLines).forEach((l, i) => {
    let t = l
    const cut = i === maxLines - 1 && lines.length >= maxLines && note.length > lines.join(' ').length
    while (t.length > 1 && ctx.measureText(cut ? `${t}…` : t).width > width) t = t.slice(0, -1)
    ctx.fillText(cut || t !== l ? `${t}…` : t, KEY_SIZE / 2, y0 + i * 11)
  })
}

/**
 * Taste 6 auf der Detailseite: oben der Projektname, in der Mitte die Seite der Dienste („1/2“, kurz = blättern)
 * bzw. bei nur einer Seite ein Pfeil zurück, unten der Hinweis, dass Halten zurückführt.
 * view: { kind: 'back', name, sub, subs, push? }
 */
function drawBackKey(ctx, view, canvas) {
  ctx.fillStyle = '#18181b'
  ctx.fillRect(0, 0, KEY_SIZE, KEY_SIZE)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#a1a1aa'
  fillLine(ctx, view.name, KEY_SIZE - 8, [12, 11, 10], 17, view.scroll?.name)
  if (view.push > 0) {
    ctx.fillStyle = `rgba(255,255,255,${0.18 * view.push})`
    ctx.fillRect(0, 0, KEY_SIZE, KEY_SIZE)
  }
  ctx.fillStyle = '#d4d4d8'
  ctx.fillText(fitText(ctx, 'halten: zurück', KEY_SIZE - 6, [11, 10, 9]), KEY_SIZE / 2, 71)
  if (view.subs > 1) {
    ctx.fillStyle = '#ffffff'
    ctx.font = `bold 24px ${FONT}`
    ctx.fillText(`${view.sub + 1}/${view.subs}`, KEY_SIZE / 2, 49)
    ctx.fillStyle = '#a1a1aa'
    ctx.beginPath()
    ctx.moveTo(KEY_SIZE - 9, 37)
    ctx.lineTo(KEY_SIZE - 4, 41)
    ctx.lineTo(KEY_SIZE - 9, 45)
    ctx.closePath()
    ctx.fill()
    return canvas
  }
  const cx = KEY_SIZE / 2
  const cy = 40
  const d = -1
  ctx.strokeStyle = '#ffffff'
  ctx.fillStyle = '#ffffff'
  ctx.lineWidth = 4
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(cx - 12 * d, cy)
  ctx.lineTo(cx + 4 * d, cy)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(cx + 13 * d, cy)
  ctx.lineTo(cx + 2 * d, cy - 9)
  ctx.lineTo(cx + 2 * d, cy + 9)
  ctx.closePath()
  ctx.fill()
  return canvas
}

/**
 * Docker-Übersicht: eine Kennzahl je Taste.
 * view: { kind: 'stat', title, value, sub?, bar? (0 … 1, Auslastung) }
 */
function drawStatKey(ctx, view, canvas) {
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, KEY_SIZE, KEY_SIZE)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#38bdf8'
  ctx.fillText(fitText(ctx, view.title, KEY_SIZE - 8, [12, 11, 10]), KEY_SIZE / 2, 16)
  ctx.fillStyle = '#ffffff'
  ctx.fillText(fitText(ctx, view.value, KEY_SIZE - 6, [22, 20, 18, 16, 14]), KEY_SIZE / 2, 43)
  if (view.link) {
    // drückbar: kleiner Pfeil rechts (öffnet eine Detailseite)
    ctx.fillStyle = '#a1a1aa'
    ctx.beginPath()
    ctx.moveTo(KEY_SIZE - 9, 30)
    ctx.lineTo(KEY_SIZE - 4, 34)
    ctx.lineTo(KEY_SIZE - 9, 38)
    ctx.closePath()
    ctx.fill()
  }
  if (view.bar != null) {
    const k = Math.max(0, Math.min(1, view.bar))
    ctx.fillStyle = '#27272a'
    ctx.fillRect(10, 51, KEY_SIZE - 20, 5)
    ctx.fillStyle = k > 0.85 ? '#ef4444' : k > 0.6 ? '#f59e0b' : '#22c55e'
    ctx.fillRect(10, 51, Math.max(k > 0 ? 2 : 0, Math.round((KEY_SIZE - 20) * k)), 5)
  }
  if (view.sub) {
    ctx.fillStyle = '#a1a1aa'
    fillLine(ctx, view.sub, KEY_SIZE - 6, [12, 11, 10], 72, view.scroll?.sub)
  }
  return canvas
}

/** RGBA-Pixel für deck.fillKeyBuffer(…, { format: 'rgba' }). */
export function keyImage(view) {
  return drawKey(view).getContext('2d').getImageData(0, 0, KEY_SIZE, KEY_SIZE).data
}

/** Tastenbilder (Canvases) als PNG im 3×2-Raster, wie auf dem Gerät. */
export function previewPng(keyCanvases, columns = 3) {
  const gap = 12
  const rows = Math.ceil(keyCanvases.length / columns)
  const canvas = createCanvas(columns * KEY_SIZE + (columns + 1) * gap, rows * KEY_SIZE + (rows + 1) * gap)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#0b0b0c'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  keyCanvases.forEach((key, i) => {
    const x = gap + (i % columns) * (KEY_SIZE + gap)
    const y = gap + Math.floor(i / columns) * (KEY_SIZE + gap)
    ctx.drawImage(key, x, y)
  })
  return canvas.toBuffer('image/png')
}
