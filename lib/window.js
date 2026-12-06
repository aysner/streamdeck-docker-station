// Fenstermodus: zeigt die 6 Tasten wie am Stream Deck im Browser – ohne Gerät, zum Ansehen am PC.
//
// Ein kleiner Webserver (nur auf 127.0.0.1) liefert eine Seite und einen MJPEG-Bildstrom der Tasten.
// Ein Klick auf eine Taste wirkt wie ein Tastendruck: der Bildschirmschoner tritt ab (die Katze rennt davon),
// danach erscheinen die normalen Tastenbilder; Taste 6 blättert durch die Seiten. Nach afterSeconds ohne Klick
// (höchstens 10 s) startet der Schoner wieder.
// Nur zum Ansehen: hier wird nie ein Docker-Projekt gestartet oder gestoppt.
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createCanvas } from '@napi-rs/canvas'
import { KEY_SIZE } from './render.js'
import { EFFECTS, createScreensaver, discardParked, effectPlaylist } from './screensaver.js'

const COLUMNS = 3
const ROWS = 2
const GAP = 16 // Abstand der Tasten wie auf der gedachten Tafel der Effekte

/**
 * options: { effect, demo, port, scale, open, config: () => Konfiguration, pages: () => Anzahl Seiten,
 *            keyCanvases: (seite) => 6 Canvases (normale Tasten der Seite), log }
 */
export function runWindow({ effect, demo = false, port = 8765, scale = 4, open = true, config, pages = () => 1, keyCanvases: pageCanvases, log }) {
  let page = 0
  const keyCanvases = () => {
    if (page >= pages()) page = 0
    return pageCanvases(page)
  }
  const S = scale
  const PAD = 14
  const W = COLUMNS * KEY_SIZE + (COLUMNS - 1) * GAP + 2 * PAD
  const H = ROWS * KEY_SIZE + (ROWS - 1) * GAP + 2 * PAD
  const screen = createCanvas(W * S, H * S)
  const g = screen.getContext('2d')
  const tile = createCanvas(KEY_SIZE, KEY_SIZE)
  const tg = tile.getContext('2d')
  const keyAt = (i) => ({ x: PAD + (i % COLUMNS) * (KEY_SIZE + GAP), y: PAD + Math.floor(i / COLUMNS) * (KEY_SIZE + GAP) })

  const state = { effect: effect ?? config().screensaver.effect, demo, saver: null, idleSince: Date.now(), frames: 0, fps: 0 }
  const playlist = effectPlaylist(() => EFFECTS.filter((e) => !config().screensaver.disabled.includes(e)))
  const nextEffect = (current) => (state.effect === 'random' ? playlist.next(current) : state.effect)

  function startSaver(name) {
    state.saver = Object.assign(createScreensaver(name, { catCalm: () => config().screensaver.catCalm, demo: state.demo }), {
      started: Date.now(),
      leaving: false,
    })
  }
  startSaver(nextEffect(null))

  // Gerät nachbilden: dunkles Gehäuse, Tasten mit runden Ecken; Pixel scharf vergrößert wie auf dem LCD.
  function roundRect(x, y, w, h, r) {
    g.beginPath()
    g.moveTo(x + r, y)
    g.arcTo(x + w, y, x + w, y + h, r)
    g.arcTo(x + w, y + h, x, y + h, r)
    g.arcTo(x, y + h, x, y, r)
    g.arcTo(x, y, x + w, y, r)
    g.closePath()
  }
  function compose(images) {
    g.fillStyle = '#18181b'
    g.fillRect(0, 0, W * S, H * S)
    g.imageSmoothingEnabled = false
    images.forEach((img, i) => {
      const { x, y } = keyAt(i)
      if (img instanceof Uint8ClampedArray || ArrayBuffer.isView(img)) {
        const data = tg.createImageData(KEY_SIZE, KEY_SIZE)
        data.data.set(img)
        tg.putImageData(data, 0, 0)
        img = tile
      }
      g.save()
      roundRect(x * S, y * S, KEY_SIZE * S, KEY_SIZE * S, 9 * S)
      g.clip()
      g.drawImage(img, x * S, y * S, KEY_SIZE * S, KEY_SIZE * S)
      g.restore()
      g.strokeStyle = 'rgba(255,255,255,0.08)'
      g.lineWidth = S
      roundRect(x * S, y * S, KEY_SIZE * S, KEY_SIZE * S, 9 * S)
      g.stroke()
    })
    return screen.toBuffer('image/jpeg', 88)
  }

  // Ein Bild: Bildschirmschoner (beim Abgang über den normalen Tasten) oder die normalen Tasten.
  function render() {
    const cfg = config().screensaver
    const s = state.saver
    if (!s && cfg.afterSeconds > 0 && Date.now() - state.idleSince >= Math.min(cfg.afterSeconds, 10) * 1000) startSaver(nextEffect(null))
    if (s && !s.leaving && state.effect === 'random' && cfg.rotateSeconds > 0 && Date.now() - s.started >= cfg.rotateSeconds * 1000) {
      startSaver(nextEffect(s.name))
    }
    const saver = state.saver
    if (!saver) return compose(keyCanvases())
    if (saver.leaving && saver.done) {
      state.saver = null
      state.idleSince = Date.now()
      return compose(keyCanvases())
    }
    return compose(saver.frame(Date.now() - saver.started, saver.leaving ? keyCanvases() : undefined))
  }

  function press(key) {
    state.idleSince = Date.now()
    const s = state.saver
    if (!s && key === 5) page = (page + 1) % pages() // rechts unten: blättern
    if (!s || s.leaving) return
    if (s.leave()) s.leaving = true
    else state.saver = null
  }

  // ---- Bildstrom an alle offenen Seiten
  const clients = new Set()
  let timer = null
  let fpsAt = Date.now()
  function loop() {
    if (!clients.size) return
    const jpg = render()
    for (const res of clients) {
      res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpg.length}\r\n\r\n`)
      res.write(jpg)
      res.write('\r\n')
    }
    state.frames++
    if (Date.now() - fpsAt >= 1000) {
      state.fps = state.frames / ((Date.now() - fpsAt) / 1000)
      state.frames = 0
      fpsAt = Date.now()
    }
  }
  function ensureLoop() {
    clearInterval(timer)
    timer = setInterval(loop, 1000 / config().screensaver.fps)
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(page({ W: W * S, H: H * S, S, PAD, effects: ['random', ...EFFECTS] }))
    }
    if (url.pathname === '/stream') {
      res.writeHead(200, {
        'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
        'Cache-Control': 'no-store',
        Connection: 'close',
      })
      clients.add(res)
      req.on('close', () => clients.delete(res))
      return
    }
    if (url.pathname === '/press' && req.method === 'POST') {
      press(Number(url.searchParams.get('key')))
      return res.end('ok')
    }
    if (url.pathname === '/set' && req.method === 'POST') {
      const e = url.searchParams.get('effect')
      if (e && ['random', ...EFFECTS].includes(e)) state.effect = e
      state.demo = url.searchParams.get('demo') === '1'
      discardParked() // „Neu starten“ heißt frisch, auch wenn die Katze gerade schlief
      startSaver(nextEffect(null))
      return res.end('ok')
    }
    if (url.pathname === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      const s = state.saver
      return res.end(JSON.stringify({ effect: state.effect, demo: state.demo, showing: s ? s.name : null, leaving: !!s?.leaving, fps: Math.round(state.fps * 10) / 10 }))
    }
    res.writeHead(404)
    res.end()
  })
  server.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}/`
    log(`Fenstermodus: ${url}  (Strg+C beendet)`)
    if (open) {
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
      try {
        spawn(cmd, [url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
      } catch {
        // kein Browser zu öffnen: Adresse steht im Log
      }
    }
  })
  ensureLoop()
  return new Promise(() => {}) // läuft bis Strg+C
}

function page({ W, H, S, PAD, effects }) {
  const keys = Array.from({ length: COLUMNS * ROWS }, (_, i) => {
    const x = (PAD + (i % COLUMNS) * (KEY_SIZE + GAP)) * S
    const y = (PAD + Math.floor(i / COLUMNS) * (KEY_SIZE + GAP)) * S
    return `<button class="key" style="left:${x}px;top:${y}px;width:${KEY_SIZE * S}px;height:${KEY_SIZE * S}px" title="Taste ${i + 1}"></button>`
  }).join('')
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>Stream Deck Mini – Fenster</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px;
         background: #0b0b0c; color: #d4d4d8; font: 15px system-ui, sans-serif; }
  .deck { position: relative; width: ${W}px; height: ${H}px; border-radius: ${10 * S}px; overflow: hidden;
          box-shadow: 0 10px 40px rgba(0,0,0,.6); max-width: 96vw; }
  .deck img { display: block; width: 100%; height: 100%; }
  .key { position: absolute; background: transparent; border: 0; border-radius: ${9 * S}px; cursor: pointer; }
  .key:active { background: rgba(255,255,255,.12); }
  .bar { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; justify-content: center; }
  select, button.btn { font: inherit; background: #27272a; color: inherit; border: 1px solid #3f3f46; border-radius: 6px; padding: 5px 10px; }
  .hint { color: #71717a; font-size: 13px; }
</style>
</head>
<body>
  <div class="deck"><img src="/stream" alt="Stream Deck Tasten">${keys}</div>
  <div class="bar">
    <label>Effekt <select id="effect">${effects.map((e) => `<option>${e}</option>`).join('')}</select></label>
    <label><input type="checkbox" id="demo"> Vorführung (cat)</label>
    <button class="btn" id="restart">Neu starten</button>
    <span id="info"></span>
  </div>
  <div class="hint">Klick auf eine Taste = Tastendruck (nur Ansicht, startet keine Projekte) · Taste rechts unten blättert</div>
<script>
  const $ = (id) => document.getElementById(id)
  document.querySelectorAll('.key').forEach((k, i) => (k.onclick = () => fetch('/press?key=' + i, { method: 'POST' })))
  const apply = () => fetch('/set?effect=' + encodeURIComponent($('effect').value) + '&demo=' + ($('demo').checked ? 1 : 0), { method: 'POST' })
  $('effect').onchange = apply
  $('demo').onchange = apply
  $('restart').onclick = apply
  let first = true
  async function poll() {
    try {
      const s = await (await fetch('/state')).json()
      if (first) { $('effect').value = s.effect; $('demo').checked = s.demo; first = false }
      $('info').textContent = (s.showing ? s.showing + (s.leaving ? ' (Abgang)' : '') : 'Tasten') + ' · ' + s.fps + ' Bilder/s'
    } catch {}
    setTimeout(poll, 1000)
  }
  poll()
</script>
</body>
</html>`
}
