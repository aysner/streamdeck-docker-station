// Abschiedsbild beim Beenden der App (config.json onExit: "goodbye"): Nachthimmel mit Mond, die Katze schläft
// auf der unteren mittleren Taste, daneben „App beendet“. Bleibt stehen, bis die App wieder startet oder das Deck
// zurückgesetzt wird (Ausstecken, Neustart) – so sieht man, dass die Tasten gerade nichts tun.
import fs from 'node:fs'
import { createCanvas, Image } from '@napi-rs/canvas'
import { KEY_SIZE, FONT } from './render.js'

const PITCH = KEY_SIZE + 16 // Tasten liegen 16 px auseinander (der Zwischenraum ist am Gerät nicht zu sehen)
const W = PITCH * 2 + KEY_SIZE
const H = PITCH + KEY_SIZE
const SLEEP = [262, 0, 47, 32, 23.3, 31.6] // Bild „sleep“ aus lib/assets/cat.png: x, y, b, h, Anker x, Anker y

// gleichmäßig verteilte, aber feste Sterne (jedes Mal dasselbe Bild)
function stars(ctx, seed) {
  let s = seed
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  for (let i = 0; i < 40; i++) {
    const x = rnd() * W
    const y = rnd() * (i < 22 ? KEY_SIZE : H)
    if (x % PITCH > KEY_SIZE || (y > KEY_SIZE && y < PITCH)) continue // nicht in den Zwischenraum
    if (y > PITCH - 4 && x > PITCH - 4 && x < PITCH + KEY_SIZE + 4) continue // nicht auf die Katze
    const r = rnd() < 0.2 ? 1.3 : 0.7
    ctx.fillStyle = `rgba(226,232,240,${0.35 + rnd() * 0.45})`
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
}

function moon(ctx, x, y, r) {
  const glow = ctx.createRadialGradient(x, y, r * 0.8, x, y, r * 2.4)
  glow.addColorStop(0, 'rgba(250,236,190,0.18)')
  glow.addColorStop(1, 'rgba(250,236,190,0)')
  ctx.fillStyle = glow
  ctx.fillRect(x - r * 2.5, y - r * 2.5, r * 5, r * 5)
  // Sichel: voller Kreis, ein versetzter Kreis schneidet heraus
  const m = createCanvas(r * 2 + 2, r * 2 + 2)
  const g = m.getContext('2d')
  g.fillStyle = '#f6e7b8'
  g.beginPath()
  g.arc(r + 1, r + 1, r, 0, Math.PI * 2)
  g.fill()
  g.globalCompositeOperation = 'destination-out'
  g.beginPath()
  g.arc(r + 1 + r * 0.55, r + 1 - r * 0.25, r * 0.88, 0, Math.PI * 2)
  g.fill()
  ctx.drawImage(m, x - r - 1, y - r - 1)
}

function sleepingCat(ctx, cx, foot, scale) {
  // Kissen
  ctx.fillStyle = '#3b2f5c'
  ctx.beginPath()
  ctx.ellipse(cx, foot - 3, 34, 9, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#4c3d75'
  ctx.beginPath()
  ctx.ellipse(cx, foot - 5, 31, 6.5, 0, 0, Math.PI * 2)
  ctx.fill()
  const sprites = new Image()
  sprites.src = fs.readFileSync(new URL('./assets/cat.png', import.meta.url))
  const [sx, sy, sw, sh, ax, ay] = SLEEP
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(sprites, sx, sy, sw, sh, cx - ax * scale, foot - 4 - ay * scale, sw * scale, sh * scale)
}

function zzz(ctx, x, y) {
  ctx.fillStyle = '#93c5fd'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  for (const [dx, dy, size, a] of [[0, 0, 9, 0.55], [8, -9, 12, 0.75], [18, -20, 15, 0.95]]) {
    ctx.globalAlpha = a
    ctx.font = `bold ${size}px ${FONT}`
    ctx.fillText('z', x + dx, y + dy)
  }
  ctx.globalAlpha = 1
}

/** Die 6 Tastenbilder als RGBA-Pixel (für fillKeyBuffer) und als Canvases (Vorschau). */
export function goodbyeKeys() {
  const panel = createCanvas(W, H)
  const ctx = panel.getContext('2d')
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, W, H)
  stars(ctx, 20250601)
  moon(ctx, PITCH * 2 + 50, 32, 15)
  sleepingCat(ctx, PITCH + KEY_SIZE / 2, PITCH + 66, 1.35)
  zzz(ctx, PITCH + 60, PITCH + 30)
  // „App beendet“ unten links
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#8d97a5'
  ctx.font = `bold 15px ${FONT}`
  ctx.fillText('App', KEY_SIZE / 2, PITCH + 30)
  ctx.fillText('beendet', KEY_SIZE / 2, PITCH + 49)

  const canvases = [0, 1].flatMap((row) =>
    [0, 1, 2].map((col) => {
      const key = createCanvas(KEY_SIZE, KEY_SIZE)
      key.getContext('2d').drawImage(panel, -col * PITCH, -row * PITCH)
      return key
    }),
  )
  return { canvases, images: canvases.map((c) => c.getContext('2d').getImageData(0, 0, KEY_SIZE, KEY_SIZE).data) }
}
