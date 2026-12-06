import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'

export function composeArgs(entry) {
  const args = ['compose']
  for (const file of entry.files) args.push('-f', file)
  if (entry.envFile) args.push('--env-file', entry.envFile)
  return args
}

/** Letzte echte Fehlerzeile aus stderr, ohne die Warnungen von Compose. */
function errorDetail(stderr, fallback) {
  const lines = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/level=warning/.test(l))
  const last = lines.at(-1)
  if (!last) return fallback
  return last.match(/msg="(.*)"$/)?.[1] ?? last
}

function run(entry, extraArgs, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(
      'docker',
      [...composeArgs(entry), ...extraArgs],
      { cwd: entry.path, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          err.detail = errorDetail(stderr, err.killed ? 'Zeitüberschreitung' : err.message)
          reject(err)
        } else {
          resolve(stdout)
        }
      },
    )
  })
}

/** Neuere Compose-Versionen liefern eine JSON-Zeile pro Container, ältere ein Array. */
function parseContainers(stdout) {
  return stdout
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => JSON.parse(l))
}

/**
 * Status eines Projekts, gezählt nach Diensten der Compose-Datei:
 *   running – alle Dienste, die dauerhaft laufen sollen, laufen
 *   partial – manche laufen, andere nicht (gestoppt, abgestürzt oder nie gestartet)
 *   stopped – keiner läuft
 *   error   – Compose oder Docker nicht erreichbar, Pfad fehlt …
 * Einmalige Dienste (andere warten mit `condition: service_completed_successfully` auf ihr Ende) zählen nicht mit.
 */
export async function getStatus(entry) {
  if (!fs.existsSync(entry.path)) {
    return { kind: 'error', label: 'Pfad fehlt', detail: `${entry.path} existiert nicht` }
  }
  try {
    const [plan, ps] = await Promise.all([servicePlan(entry), run(entry, ['ps', '-a', '--format', 'json'], 15_000)])
    const containers = parseContainers(ps)
    const up = new Set(containers.filter((c) => c.State === 'running').map((c) => c.Service))
    const lasting = plan.services.filter((name) => !plan.oneOff.has(name))
    const total = lasting.length
    const running = lasting.filter((name) => up.has(name)).length
    let kind = 'stopped'
    if (running > 0) kind = running === total ? 'running' : 'partial'
    else if (!total && up.size) kind = 'running' // nur einmalige Dienste, die gerade laufen
    const ids = containers.filter((c) => c.State === 'running').map((c) => c.ID)
    return { kind, running, total, ids }
  } catch (err) {
    const dockerDown = /Cannot connect to the Docker daemon|permission denied.*docker/i.test(err.detail)
    return { kind: 'error', label: dockerDown ? 'Docker?' : 'Fehler', detail: err.detail }
  }
}

// Dienste laut Compose-Datei, einige Sekunden zwischengespeichert (die Datei ändert sich selten,
// `docker compose config` kostet aber bei jeder Abfrage Zeit)
const PLAN_TTL_MS = 30_000
const plans = new Map()
async function servicePlan(entry) {
  const key = JSON.stringify([entry.path, entry.files, entry.envFile])
  const cached = plans.get(key)
  if (cached && Date.now() - cached.at < PLAN_TTL_MS) return cached.plan
  const config = JSON.parse(await run(entry, ['config', '--format', 'json'], 15_000))
  const services = Object.keys(config.services ?? {})
  const oneOff = new Set()
  for (const svc of Object.values(config.services ?? {})) {
    for (const [dep, opts] of Object.entries(svc.depends_on ?? {})) {
      if (opts?.condition === 'service_completed_successfully') oneOff.add(dep)
    }
  }
  const plan = { services, oneOff }
  plans.set(key, { at: Date.now(), plan })
  return plan
}

const UNITS = { B: 1, KB: 1e3, KIB: 1024, MB: 1e6, MIB: 1024 ** 2, GB: 1e9, GIB: 1024 ** 3, TB: 1e12, TIB: 1024 ** 4 }

const toBytes = (num, unit) => Number(num) * (UNITS[unit.toUpperCase()] ?? 1)

function docker(args, timeout = 15_000) {
  return new Promise((resolve) => {
    // Bei Fehlern das, was gelesen wurde (z. B. ist ein Container gerade verschwunden) – sonst leer
    execFile('docker', args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (_err, stdout) => resolve(stdout ?? ''))
  })
}

/**
 * Alle laufenden Container: { usage: Map Kurz-ID → Bytes, containers: [{ id, name, cpu (% eines Kerns), mem }] }.
 * Ein einziger `docker stats --no-stream` (dauert etwa 2 s).
 */
export async function dockerStats() {
  const out = await docker(['stats', '--no-stream', '--format', '{{.ID}}\t{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'])
  const usage = new Map()
  const containers = []
  for (const line of out.split('\n')) {
    const m = line.match(/^(\w+)\t(.*?)\t([\d.]+)%\t([\d.]+)\s*([KMGT]?i?B)/i)
    if (!m) continue
    const mem = toBytes(m[4], m[5])
    usage.set(m[1], mem)
    containers.push({ id: m[1], name: m[2], cpu: Number(m[3]), mem })
  }
  return { usage, containers }
}

/** Container insgesamt und laufend */
export async function containerCounts() {
  const states = (await docker(['ps', '-a', '--format', '{{.State}}'])).split('\n').filter(Boolean)
  return { total: states.length, running: states.filter((st) => st === 'running').length }
}

/** Plattenplatz von Docker (`docker system df`): { total, images, volumes } – Bytes und Anzahl */
export async function diskUsage() {
  const out = await docker(['system', 'df', '--format', '{{.Type}}\t{{.TotalCount}}\t{{.Size}}'])
  const df = { total: 0, images: 0, volumes: 0 }
  for (const line of out.split('\n')) {
    const m = line.match(/^(.*?)\t(\d+)\t([\d.]+)\s*([KMGT]?i?B)/i)
    if (!m) continue
    df.total += toBytes(m[3], m[4])
    if (m[1] === 'Images') df.images = Number(m[2])
    if (m[1] === 'Local Volumes') df.volumes = Number(m[2])
  }
  return out ? df : null
}

/** Speicher aller laufenden Container eines Projekts zusammen (undefined, wenn unbekannt) */
export function projectMemory(status, usage) {
  const ids = status?.ids ?? []
  const known = ids.filter((id) => usage.has(id.slice(0, 12)))
  if (!known.length) return undefined
  return known.reduce((sum, id) => sum + usage.get(id.slice(0, 12)), 0)
}

/** 235.8 MiB → „236 MB“, 1.3 GiB → „1.3 GB“ (Binärwerte, wie docker stats sie zählt) */
export function formatMemory(bytes) {
  const mb = bytes / 1024 ** 2
  if (mb < 1) return '<1 MB'
  if (mb < 999.5) return `${Math.round(mb)} MB`
  const gb = mb / 1024
  return `${gb < 9.95 ? gb.toFixed(1) : Math.round(gb)} GB`
}

/**
 * Alle Dienste eines Projekts (auch die, die gerade nicht laufen), nach Namen sortiert:
 * [{ service, state ('running', 'exited', 'restarting', 'none' …), exitCode, health, id, note }]
 * note: bei Problemen (abgestürzt, startet ständig neu, ungesund) die letzte Zeile aus dem Log.
 */
export async function projectServices(entry) {
  const [names, ps] = await Promise.all([run(entry, ['config', '--services'], 15_000), run(entry, ['ps', '-a', '--format', 'json'], 15_000)])
  const containers = parseContainers(ps)
  const list = names
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .sort() // feste Reihenfolge: Compose liefert die Dienste nicht immer gleich sortiert
    .map((service) => {
      const c = containers.find((x) => x.Service === service)
      return { key: service, service, state: c?.State ?? 'none', exitCode: c?.ExitCode, health: c?.Health ?? '', id: c?.ID }
    })
  await Promise.all(list.filter(serviceFailing).map(async (svc) => (svc.note = await lastLogLine(svc.id))))
  return list
}

const dockerRun = (args, timeout) =>
  new Promise((resolve, reject) =>
    execFile('docker', args, { timeout }, (err, stdout, stderr) =>
      err ? reject(Object.assign(err, { detail: errorDetail(stderr ?? '', err.message) })) : resolve(stdout),
    ),
  )
/**
 * Alle Container auf dem Rechner (auch gestoppte), zuletzt gestartete zuerst – im selben Format wie projectServices:
 * service = Name des Dienstes (bei Compose) bzw. des Containers, tag = Compose-Projekt, startedAt = letzter Start (ms).
 */
export async function allContainers() {
  const out = await new Promise((resolve, reject) =>
    execFile('docker', ['ps', '-a', '--format', '{{json .}}'], { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? reject(Object.assign(err, { detail: errorDetail(stderr ?? '', err.message) })) : resolve(stdout),
    ),
  )
  const list = out
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
    .map((c) => {
      const label = (name) => c.Labels?.match(new RegExp(`(?:^|,)${name.replace(/\./g, '\\.')}=([^,]*)`))?.[1]
      const exit = c.Status?.match(/^Exited \((-?\d+)\)/)
      return {
        key: c.ID,
        id: c.ID,
        name: c.Names,
        service: label('com.docker.compose.service') ?? c.Names,
        tag: label('com.docker.compose.project') ?? '',
        state: c.State,
        exitCode: exit ? Number(exit[1]) : undefined,
        health: /\(unhealthy\)/.test(c.Status) ? 'unhealthy' : /\(healthy\)/.test(c.Status) ? 'healthy' : '',
      }
    })
  // Letzter Start steht nur in `docker inspect` (State.StartedAt); nie gestartete Container ans Ende
  const started = new Map()
  if (list.length) {
    const out = await dockerRun(['inspect', '--format', '{{.Id}} {{.State.StartedAt}}', ...list.map((c) => c.id)], 15_000).catch(() => '')
    for (const line of out.split('\n')) {
      const [id, at] = line.split(' ')
      const t = Date.parse(at)
      if (id && t > 0) started.set(id.slice(0, 12), t)
    }
  }
  for (const c of list) c.startedAt = started.get(c.id.slice(0, 12)) ?? 0
  list.sort((a, b) => b.startedAt - a.startedAt || a.name.localeCompare(b.name))
  await Promise.all(list.filter(serviceFailing).map(async (c) => (c.note = await lastLogLine(c.id))))
  return list
}

export const containerStop = (id) => dockerRun(['stop', id], 5 * 60_000)
export const containerStart = (id) => dockerRun(['start', id], 5 * 60_000)

export const serviceFailing = (svc) =>
  (svc.state === 'exited' && svc.exitCode !== 0) || svc.state === 'restarting' || svc.state === 'dead' || svc.health === 'unhealthy'

/** Letzte nicht leere Zeile aus dem Log eines Containers (Fehlerausgabe bevorzugt), ohne Farbcodes */
function lastLogLine(id) {
  if (!id) return Promise.resolve('')
  return new Promise((resolve) => {
    execFile('docker', ['logs', '--tail', '5', id], { timeout: 10_000 }, (_err, stdout = '', stderr = '') => {
      const last = (text) => text.replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((l) => l.trim()).filter(Boolean).at(-1)
      const line = last(stderr) ?? last(stdout) ?? ''
      resolve(/^Error response from daemon/.test(line) ? '' : line) // z. B. Logtreiber ohne Lesen
    })
  })
}

/** Einen einzelnen Dienst stoppen bzw. starten */
export const serviceStop = (entry, service) => run(entry, ['stop', service], 5 * 60_000)
export const serviceStart = (entry, service) => run(entry, ['up', '-d', service], 10 * 60_000)

/** Läuft der Dienst (auch wenn er gerade ständig neu startet)? Dann stoppt ein Druck ihn, sonst startet er ihn. */
export const serviceUp = (svc) => svc.state === 'running' || svc.state === 'restarting'

/**
 * Logs in einem Terminalfenster auf dem PC öffnen: `docker compose logs -f` des Projekts oder eines Dienstes.
 * note: wird vorher rot ausgegeben (z. B. die Fehlermeldung von `up`). Liefert den Namen des Terminals.
 */
export function openLogs(entry, { service, note = '', title = 'Logs' } = {}) {
  const exists = fs.existsSync(entry.path)
  const cmd = exists ? ['docker', ...composeArgs(entry), 'logs', '-f', '--tail', '200', ...(service ? [service] : [])] : ['true']
  return logsWindow(cmd, { cwd: exists ? entry.path : os.homedir(), note, title })
}

/** Logs eines einzelnen Containers (`docker logs -f`) in einem Terminalfenster */
export const openContainerLogs = (id, { note = '', title = 'Logs' } = {}) =>
  logsWindow(['docker', 'logs', '-f', '--tail', '200', id], { cwd: os.homedir(), note, title })

function logsWindow(cmd, { cwd, note, title }) {
  // Hinweis und Befehl als Argumente/Umgebung, nicht in den Skripttext – so stört kein Anführungszeichen
  const script = 'if [ -n "$SD_NOTE" ]; then printf "\\033[1;31m%s\\033[0m\\n\\n" "$SD_NOTE"; fi; exec "$@"'
  return openTerminal({ cwd, title, hold: true, env: { SD_NOTE: note }, argv: ['sh', '-c', script, 'sh', ...cmd] })
}

/**
 * Shell in einem laufenden Dienst öffnen (`docker compose exec`, bash wenn vorhanden, sonst sh).
 * Das Fenster schließt sich mit der Shell; geht etwas schief, bleibt es offen, bis man Enter drückt.
 */
export const openShell = (entry, service, { title = 'Shell' } = {}) =>
  shellWindow(['docker', ...composeArgs(entry), 'exec', service], { cwd: entry.path, title })

/** Shell in einem laufenden Container (`docker exec -it`) */
export const openContainerShell = (id, { title = 'Shell' } = {}) => shellWindow(['docker', 'exec', '-it', id], { cwd: os.homedir(), title })

function shellWindow(exec, { cwd, title }) {
  const inner = 'command -v bash >/dev/null 2>&1 && exec bash || exec sh'
  const script = '"$@" || { printf "\\n\\033[1;31mShell nicht möglich (siehe oben). Enter schließt.\\033[0m"; read _; }'
  return openTerminal({ cwd, title, hold: false, argv: ['sh', '-c', script, 'sh', ...exec, 'sh', '-c', inner] })
}

/** Befehl (argv) in einem neuen Terminalfenster: Konsole, sonst xterm. Liefert den Namen des Terminals. */
function openTerminal({ cwd, title, hold, env = {}, argv }) {
  const terminals = [
    ['konsole', ['--workdir', cwd, ...(hold ? ['--hold'] : []), '-p', `tabtitle=${title}`, '-e', ...argv]],
    ['xterm', ['-T', title, ...(hold ? ['-hold'] : []), '-e', ...argv]],
  ]
  return new Promise((resolve, reject) => {
    const attempt = (i) => {
      if (i >= terminals.length) return reject(new Error('kein Terminal gefunden (konsole, xterm)'))
      const [bin, args] = terminals[i]
      const child = spawn(bin, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: 'ignore' })
      child.once('error', (err) => (err.code === 'ENOENT' ? attempt(i + 1) : reject(err)))
      child.once('spawn', () => {
        child.unref()
        resolve(bin)
      })
    }
    attempt(0)
  })
}

export const composeUp = (entry) => run(entry, ['up', '-d'], 30 * 60_000)
export const composeDown = (entry) => run(entry, ['down'], 10 * 60_000)
