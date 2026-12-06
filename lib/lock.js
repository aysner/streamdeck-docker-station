// Bildschirmsperre der Sitzung beobachten (KDE Plasma, GNOME … über org.freedesktop.ScreenSaver auf dem Session-Bus).
// Ein `gdbus monitor` meldet ActiveChanged sofort; zusätzlich wird regelmäßig nachgefragt, falls ein Signal fehlt.
// Ohne D-Bus (z. B. kein grafisches Login) gilt der Bildschirm einfach als nicht gesperrt.
import { execFile, spawn } from 'node:child_process'

const DEST = 'org.freedesktop.ScreenSaver'
const OBJECT = '/org/freedesktop/ScreenSaver'
const CHECK_MS = 15_000

/** Ruft onChange(gesperrt) bei jeder Änderung auf (auch einmal zu Beginn, falls gesperrt). Liefert { locked, stop }. */
export function watchScreenLock(onChange, log = () => {}) {
  let locked = false
  let monitor = null
  let stopped = false
  let warned = false

  const set = (value) => {
    if (value === locked) return
    locked = value
    onChange(locked)
  }

  function query() {
    execFile('gdbus', ['call', '--session', '--dest', DEST, '--object-path', OBJECT, '--method', `${DEST}.GetActive`], { timeout: 5000 }, (err, out) => {
      if (err) {
        if (!warned) log(`Bildschirmsperre nicht abfragbar (${err.code === 'ENOENT' ? 'gdbus fehlt' : 'kein D-Bus'}), Tasten bleiben immer aktiv`)
        warned = true
        return
      }
      set(/\btrue\b/.test(out))
    })
  }

  function listen() {
    if (stopped) return
    // ohne --object-path: KDE sendet das Signal je nach Version auf /ScreenSaver oder /org/freedesktop/ScreenSaver
    monitor = spawn('gdbus', ['monitor', '--session', '--dest', DEST], { stdio: ['ignore', 'pipe', 'ignore'] })
    let rest = ''
    monitor.stdout.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()
      for (const line of lines) {
        const m = line.match(/ActiveChanged \((true|false),\)/)
        if (m) set(m[1] === 'true')
      }
    })
    monitor.on('error', () => {})
    monitor.on('exit', () => {
      monitor = null
      if (!stopped) setTimeout(listen, 5000) // z. B. nach einem Neustart der Sitzung
    })
  }

  query()
  listen()
  const timer = setInterval(query, CHECK_MS)
  timer.unref()
  return {
    get locked() {
      return locked
    },
    stop() {
      stopped = true
      clearInterval(timer)
      monitor?.kill()
    },
  }
}
