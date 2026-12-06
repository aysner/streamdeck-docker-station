#!/usr/bin/env node
// Stream Deck Mini → Docker Compose: ein Druck startet ein Projekt, der nächste fährt es herunter.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { listStreamDecks, openStreamDeck } from '@elgato-stream-deck/node'
import {
  CONFIG_PATH,
  ConfigError,
  DEFAULT_COMPOSE_FILES,
  KEY_COUNT,
  MAX_SLOT,
  PER_PAGE,
  isStatsPage,
  pageCount,
  projectPages,
  slotLabel,
  slotOf,
  expandHome,
  findComposeLikeFiles,
  loadConfig,
  readRawConfig,
  writeRawConfig,
} from './lib/config.js'
import {
  composeDown,
  composeUp,
  containerCounts,
  diskUsage,
  dockerStats,
  formatMemory,
  getStatus,
  allContainers,
  containerStart,
  containerStop,
  openContainerLogs,
  openContainerShell,
  openLogs,
  openShell,
  projectMemory,
  projectServices,
  serviceFailing,
  serviceStart,
  serviceStop,
  serviceUp,
} from './lib/compose.js'
import { MORPH_MS, REVEAL_MS, SPINNER_STEPS, drawKey, keyImage, previewPng, withScroll } from './lib/render.js'
import { EFFECTS, PLUGINS, createScreensaver, effectPlaylist } from './lib/screensaver.js'
import { runWindow } from './lib/window.js'
import { watchScreenLock } from './lib/lock.js'
import { goodbyeKeys } from './lib/goodbye.js'

const ERROR_SHOWN_MS = 15_000
const PAINT_INTERVAL_MS = 100
const ANIM_INTERVAL_MS = 40 // schneller, solange ein Ladering oder Übergang läuft

const log = (...args) => console.log(new Date().toLocaleTimeString('de-DE'), ...args)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class UsageError extends Error {}

/**
 * Was eine Taste anzeigen soll, abgeleitet aus Konfiguration und aktuellem Zustand.
 * Läuft gerade ein Übergang (state.reveal), kommen der alte Zustand und der Fortschritt dazu.
 */
function viewFor(entry, state, frame = 0, now = Date.now()) {
  const view = baseView(entry, state, frame, now)
  const r = state?.reveal
  if (!r || now - r.t0 >= r.dur || !entry) return view
  const k = Math.round(((now - r.t0) / r.dur) * 20) / 20 // in Stufen, damit gleiche Bilder nicht neu gesendet werden
  return { ...view, prev: r.prev, reveal: k, transition: r.mode }
}

/**
 * Die 6 Tastenansichten einer Seite: auf den Tasten 1–5 die Plätze der Seite (auf der letzten Seite die
 * Docker-Übersicht), rechts unten die Blättertaste.
 * stateOf(platz) liefert den Zustand eines Platzes (Status, läuft gerade …), docker die Übersicht (dockerSnapshot).
 */
function pageViews(config, stateOf, page, { frame = 0, now = Date.now(), docker } = {}) {
  const pages = pageCount(config)
  const views = isStatsPage(config, page)
    ? statsViews(docker)
    : Array.from({ length: PER_PAGE }, (_, key) => {
        const n = slotOf(page, key)
        return viewFor(config.keys[n], stateOf(n), frame, now)
      })
  views.push({ kind: 'page', page, pages, stats: true, marks: pageMarks(config, stateOf, pages, now) })
  return views
}

/** Docker allgemein, eine Kennzahl je Taste: Container, RAM, CPU, größter Container, Plattenplatz */
function statsViews(docker) {
  const wait = (title) => ({ kind: 'stat', title, value: '…' })
  const st = docker?.stats
  const counts = docker?.counts
  const totalMem = os.totalmem()
  const cores = os.availableParallelism()
  const mem = st?.containers.reduce((sum, c) => sum + c.mem, 0) ?? 0
  const cpu = (st?.containers.reduce((sum, c) => sum + c.cpu, 0) ?? 0) / cores // % der ganzen Maschine
  const top = st?.containers.toSorted((a, b) => b.mem - a.mem)[0]
  const df = docker?.disk
  return [
    counts ? { kind: 'stat', title: 'Container', value: `${counts.running}`, sub: `von ${counts.total}`, bar: counts.total ? counts.running / counts.total : 0, link: true } : wait('Container'),
    st ? { kind: 'stat', title: 'RAM', value: mem ? formatMemory(mem) : '0 MB', sub: `von ${formatMemory(totalMem)}`, bar: mem / totalMem } : wait('RAM'),
    st ? { kind: 'stat', title: 'CPU', value: `${cpu < 9.95 ? cpu.toFixed(1) : Math.round(cpu)} %`, sub: `${cores} Kerne`, bar: cpu / 100 } : wait('CPU'),
    st ? (top ? { kind: 'stat', title: 'Größter', value: formatMemory(top.mem), sub: top.name } : { kind: 'stat', title: 'Größter', value: '–', sub: 'nichts läuft' }) : wait('Größter'),
    df ? { kind: 'stat', title: 'Platte', value: formatMemory(df.total), sub: `${df.images} Images` } : wait('Platte'),
  ]
}

/**
 * Docker-Übersicht holen (für die letzte Seite). prev: die letzte Übersicht – der Plattenplatz
 * (`docker system df`, langsam) wird nur jede Minute neu geholt.
 */
async function dockerSnapshot(prev) {
  const diskDue = !prev?.disk || Date.now() - prev.diskAt > 60_000
  const [stats, counts, disk] = await Promise.all([dockerStats(), containerCounts(), diskDue ? diskUsage() : prev.disk])
  return { stats, counts, disk, diskAt: diskDue ? Date.now() : prev.diskAt }
}

// Je Seite eine Markierung für die Punkte der Blättertaste: startet/stoppt > Fehler > läuft
function pageMarks(config, stateOf, pages, now = Date.now()) {
  return Array.from({ length: pages }, (_, p) => {
    let mark = null
    if (isStatsPage(config, p)) return null
    for (let key = 0; key < PER_PAGE; key++) {
      const n = slotOf(p, key)
      if (!config.keys[n]) continue
      const st = stateOf(n)
      if (st?.busy) return 'busy'
      if (st?.status?.kind === 'error' || (st?.error && st.error.until > now)) mark = 'error'
      else if (['running', 'partial'].includes(st?.status?.kind) && mark !== 'error') mark = 'run'
    }
    return mark
  })
}

// Übergang für eine Taste merken: vom jetzt angezeigten Zustand (prev) in den nächsten
function startTransition(s, entry, mode) {
  const prev = baseView(entry, s)
  s.reveal = { t0: Date.now(), prev, mode, dur: mode === 'morph' ? MORPH_MS : REVEAL_MS }
}

function baseView(entry, state, frame = 0, now = Date.now()) {
  if (!entry) return { kind: 'empty' }
  const name = entry.name
  if (state?.busy) {
    // Ladering nach der Uhr, damit er gleichmäßig läuft, egal wie oft gezeichnet wird
    const step = Math.floor(now / (1200 / SPINNER_STEPS))
    return { kind: 'busy', name, icon: 'spinner', frame: step, text: state.busy === 'up' ? 'startet…' : 'stoppt…' }
  }
  if (state?.error && state.error.until > now) return { kind: 'error', name, icon: 'error', text: state.error.label }
  const status = state?.status
  switch (status?.kind) {
    case 'running':
    case 'partial': {
      // Speicher aller Container zusammen (kommt ein paar Sekunden nach dem Start dazu)
      const mem = state.mem != null ? formatMemory(state.mem) : null
      const count = `${status.running}/${status.total}`
      const text = status.kind === 'partial' ? (mem ? `${count} · ${mem}` : `läuft ${count}`) : (mem ?? `läuft ${count}`)
      return { kind: status.kind, name, icon: 'stop', text }
    }
    case 'stopped':
      return { kind: 'stopped', name, icon: 'start', text: 'aus' }
    case 'error':
      return { kind: 'error', name, icon: 'error', text: status.label }
    default:
      return { kind: 'stopped', name, text: '…' }
  }
}

// ---------------------------------------------------------------- Dienst

function parseEffect(name) {
  if (name === 'cat2') return 'cat' // früherer Name der Katze
  if (name !== undefined && ![...EFFECTS, 'random'].includes(name)) {
    throw new UsageError(`Effekt "${name}" gibt es nicht (${[...EFFECTS, 'random'].join(', ')})`)
  }
  return name
}

const sameImage = (a, b) =>
  Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))

async function runDaemon(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { 'screensaver-now': { type: 'boolean' }, effect: { type: 'string' }, demo: { type: 'boolean' } },
  })
  const effectOverride = parseEffect(values.effect)
  const demo = values.demo ?? false // Vorführung: der Effekt zeigt alle seine Abläufe (bisher nur cat)
  let config = loadConfig()
  const slots = new Map() // Platz (1, 2, …) → { gen, status, busy, error }
  let page = 0 // angezeigte Seite (Taste 6 blättert)
  let pageTurn = null // Seitenwechsel läuft: { t0, prev (alte Ansichten der Tasten 1–5) }
  const PAGE_MS = 260 // alle Tasten schieben sich gleichzeitig
  const ZOOM_MS = 320 // Detailseite auf/zu
  // Langer Druck: Taste so lange gehalten. Tasten mit einer Aktion für lange Drücke (Blättertaste, Projekte,
  // Dienste) lösen die normale Aktion deshalb erst beim Loslassen aus.
  const LONG_PRESS_MS = 700
  const HOLD_BAR_AFTER_MS = 150 // erst dann den Balken zeigen, damit kurze Drücke nicht flackern
  const holds = new Map() // Tastenindex → { t0, levels, level (erreichte Stufe), fired, timers }
  // Detailseite eines Projekts (langer Druck auf eine nicht rote Projekttaste): ein Dienst je Taste
  let saverPaused = false // Bildschirmschoner von Hand pausiert (gilt bis zum nächsten langen Druck oder Neustart)
  let saverToggledAt = 0
  let detail = null // { n (Platz), sub (Unterseite), services (null = lädt), busy: Map Dienst → 'stop' | 'up', loading }
  const slotState = (n) => {
    if (!slots.has(n)) slots.set(n, { gen: 0 })
    return slots.get(n)
  }
  const shown = new Array(KEY_COUNT).fill(null) // zuletzt gesendetes Bild je Taste
  // Die Katze – immer dieselbe: im Bildschirmschoner in ihrer Wohnung, sonst als Mitbewohner auf den freien Tasten
  // (config.json freeKeyCat). Eigene Uhr, die nur läuft, solange sie gezeichnet wird.
  let buddy = null
  let buddyFree = new Set() // freie Tasten (Index 0–4), auf denen sie sich aufhalten darf
  let buddyT = 0
  let buddyLast = 0
  const theCat = () =>
    (buddy ??= createScreensaver('cat', {
      companion: true,
      free: () => buddyFree,
      catCalm: () => config.screensaver.catCalm,
      asleep: () => locked,
      demo,
    }))
  function catFrame(under, { hidden = false } = {}) {
    const t = Date.now()
    const gap = t - buddyLast
    buddyT += gap > 500 ? 50 : gap // nach einer Pause (anderer Bildschirmschoner) einfach weiter
    buddyLast = t
    if (hidden) return theCat().tick(buddyT)
    return theCat().frame(buddyT, under)
  }
  // Bildschirmschoner „cat“: die gemeinsame Katze in ihrer Wohnung
  function catSaver() {
    const c = theCat()
    c.setMode('room')
    return {
      name: 'cat',
      frame: (_t, under) => catFrame(under),
      leave: () => c.leave({ park: false }), // schläft sie, bleibt sie liegen (kein Abgang)
      get done() {
        return c.done
      },
    }
  }
  const buddyShown = new Array(KEY_COUNT).fill(null) // zuletzt gesendetes Katzenbild je Taste
  let deck = null
  let deckPath = null
  let connecting = false
  let frame = 0
  let lastActivity = Date.now()
  let forceSaver = values['screensaver-now'] ?? false // zum Ausprobieren: Schoner sofort zeigen
  let saver = null // laufender Bildschirmschoner
  // Von Hand gewählter Effekt (Blättertaste doppelt lang): gilt bis zum Neustart auch für den automatischen Start –
  // vor screensaver.effect aus config.json (und --effect), bis dort der Effekt geändert wird.
  let picked = null // { effect, configEffect: was damals in config.json stand }
  const playlist = effectPlaylist(() => EFFECTS.filter((e) => !config.screensaver.disabled.includes(e)))
  const fpsReported = new Set() // Bildrate je Effekt nur einmal ins Log
  let lastStatusSignature = null

  // Bildschirm der Sitzung gesperrt: keine Projekte starten oder stoppen, die Katze schläft.
  // Nach dem Entsperren läuft der Schoner weiter (bis zum nächsten Tastendruck), die Katze wacht nur auf –
  // und darf das in Ruhe tun, bevor bei 'random' der nächste Effekt kommt.
  let locked = false
  let lockedSince = 0
  let lockNoticeAt = 0
  // Lange gesperrt (lockedOffMinutes): Display ganz aus – Helligkeit 0, es wird nichts mehr gezeichnet.
  // Ein Tastendruck schaltet es wieder ein; ohne weiteren Druck geht es nach WAKE_OFF_MS wieder aus.
  const WAKE_OFF_MS = 2 * 60_000
  let wokenAt = 0
  const displayOff = () => {
    if (!locked || !(config.lockedOffMinutes > 0)) return false
    const now = Date.now()
    if (wokenAt && now - wokenAt < Math.min(WAKE_OFF_MS, config.lockedOffMinutes * 60_000)) return false
    return wokenAt ? true : now - lockedSince >= config.lockedOffMinutes * 60_000
  }
  let wasOff = false
  let holdRotationUntil = 0
  watchScreenLock((value) => {
    locked = value
    if (value) {
      lockedSince = Date.now()
      wokenAt = 0
      log('Bildschirm gesperrt: Tasten aus')
      forceSaver = true // bleibt nach dem Entsperren an, bis eine Taste gedrückt wird (der laufende Effekt bleibt)
    } else {
      log('Bildschirm entsperrt: Tasten wieder aktiv')
      holdRotationUntil = Date.now() + 25_000 // aufwachen, strecken, gähnen
    }
  }, log)

  // Tastendruck, Statuswechsel oder neue Konfiguration: Bildschirmschoner beenden bzw. Timer neu starten.
  function activity() {
    lastActivity = Date.now()
    forceSaver = false
  }

  async function refresh(n) {
    const entry = config.keys[n]
    if (!entry) return
    const s = slotState(n)
    if (s.busy) return
    const gen = s.gen
    const status = await getStatus(entry)
    // Ergebnis verwerfen, wenn inzwischen gedrückt oder die Konfiguration geändert wurde.
    if (s.gen !== gen || s.busy || config.keys[n] !== entry) return
    if (status.kind === 'error' && status.detail !== s.status?.detail) log(`${entry.name}: ${status.detail}`)
    s.status = status
  }

  const refreshAll = () => Promise.all(Object.keys(config.keys).map((n) => refresh(Number(n))))

  // Docker-Übersicht und Speicher laufender Projekte: ein `docker stats` für alle (dauert ~2 s, darum nebenher)
  let memBusy = false
  let docker = null
  async function refreshMemory() {
    if (memBusy) return
    memBusy = true
    try {
      docker = await dockerSnapshot(docker)
      const usage = docker.stats.usage
      for (const [n, s] of slots) {
        const ids = s.status?.ids
        s.mem = ids?.length && config.keys[n] ? (projectMemory(s.status, usage) ?? s.mem) : undefined
      }
    } finally {
      memBusy = false
    }
  }

  async function onPress(n) {
    const entry = config.keys[n]
    if (!entry) return
    const s = slotState(n)
    if (s.busy) return
    s.error = null
    // Bei unbekanntem Zustand oder Fehler: nur neu prüfen, nichts starten oder stoppen.
    if (!s.status || s.status.kind === 'error') return refresh(n)

    const action = s.status.kind === 'stopped' ? 'up' : 'down'
    // aus → Laden: ▶ schrumpft, der Ring wächst; grün → Laden: das Grün zieht sich zusammen
    startTransition(s, entry, action === 'up' ? 'morph' : 'shrink')
    s.gen++
    s.busy = action
    log(`${entry.name}: docker compose ${action === 'up' ? 'up -d' : 'down'} …`)
    const started = Date.now()
    try {
      await (action === 'up' ? composeUp(entry) : composeDown(entry))
      log(`${entry.name}: fertig nach ${((Date.now() - started) / 1000).toFixed(1)} s`)
    } catch (err) {
      log(`${entry.name}: ${action} fehlgeschlagen: ${err.detail}`)
      s.error = { label: 'Fehler', until: Date.now() + ERROR_SHOWN_MS, detail: err.detail }
    }
    // Neuen Status holen, solange noch der Ladering läuft (sonst blitzt kurz der alte Zustand auf)
    let status = null
    try {
      status = await getStatus(entry)
    } catch {
      // dann eben beim nächsten Abfragen
    }
    // Laden → neuer Zustand: gestartet wächst das Grün aus dem Ring, gestoppt wird aus dem Ring wieder ▶
    const next = { ...s, busy: null, status: status && config.keys[n] === entry ? status : s.status }
    const kind = baseView(entry, next).kind
    if (!s.error && ['running', 'partial'].includes(kind)) startTransition(s, entry, 'grow')
    else if (!s.error && kind === 'stopped') startTransition(s, entry, 'morph')
    s.busy = null
    s.mem = undefined
    if (status && config.keys[n] === entry) s.status = status
    if (action === 'up') refreshMemory() // Speicher gleich zeigen, nicht erst beim nächsten Abfragen
  }

  function saverWanted() {
    if (locked) return true // gesperrt: immer Bildschirmschoner (die Katze schläft dabei)
    const { afterSeconds } = config.screensaver
    // Von Hand pausiert (langer Druck auf die Blättertaste): kein automatischer Start, gesperrt aber schon (siehe oben)
    const idle = !saverPaused && afterSeconds > 0 && Date.now() - lastActivity >= afterSeconds * 1000
    // Nie über einem Projekt, das gerade startet oder stoppt.
    return (forceSaver || idle) && ![...slots.values()].some((s) => s.busy)
  }

  function manualEffect() {
    const { effect, configEffect } = picked ?? {}
    const usable = EFFECTS.includes(effect) && !config.screensaver.disabled.includes(effect)
    return usable && configEffect === config.screensaver.effect ? effect : null
  }
  const configuredEffect = () => manualEffect() ?? effectOverride ?? config.screensaver.effect
  const nextEffect = (current) => (configuredEffect() === 'random' ? playlist.next(current) : configuredEffect())

  function rotationDue() {
    const { rotateSeconds } = config.screensaver
    return (
      !locked &&
      Date.now() >= holdRotationUntil &&
      !saver.leaving &&
      configuredEffect() === 'random' &&
      rotateSeconds > 0 &&
      Date.now() - saver.started >= rotateSeconds * 1000
    )
  }

  function makeSaver(name, last = []) {
    // Object.assign statt {...}: done ist ein Getter und muss lebendig bleiben.
    // Optionen als Getter: Änderungen an config.json wirken auch auf den laufenden Schoner.
    const base = name === 'cat' ? catSaver() : createScreensaver(name, { catCalm: () => config.screensaver.catCalm, demo, asleep: () => locked })
    return Object.assign(base, {
      started: Date.now(),
      frames: 0,
      writes: 0,
      last, // zuletzt gesendete Bilder; beim Wechsel behalten, damit gleich gebliebene Tasten nicht neu gesendet werden
      leaving: false, // Taste gedrückt, der Effekt läuft noch aus (über den Tastenbildern)
    })
  }

  // Tastenansichten ohne Übergänge: Detailseite oder normale Seite
  function baseViews(now = Date.now()) {
    if (page >= pageCount(config)) page = 0 // z. B. nach dem Freigeben von Plätzen
    return detail ? detailViews(now) : pageViews(config, (n) => slots.get(n), page, { frame, now, docker })
  }

  // Aktuelle Tastenansichten, beim Blättern mit Schiebe-Übergang und Haltebalken
  function currentViews() {
    const now = Date.now()
    const views = baseViews(now)
    if (pageTurn) {
      const e = now - pageTurn.t0
      const zoom = pageTurn.mode === 'zoom'
      const dur = zoom ? ZOOM_MS : PAGE_MS
      if (e > Math.max(dur, 300)) pageTurn = null
      else {
        const k = Math.min(1, e / dur)
        for (let i = 0; i < (zoom ? KEY_COUNT : PER_PAGE); i++) {
          if (k < 1) {
            views[i] = { ...views[i], prev: pageTurn.prev[i], reveal: Math.round(k * 12) / 12, transition: pageTurn.mode, slideDir: pageTurn.dir }
          }
        }
        if (!zoom) views[PER_PAGE].push = Math.max(0, Math.round((1 - e / 300) * 6) / 6) // Blättertaste leuchtet kurz auf
      }
    }
    // Blättertaste: Bildschirmschoner pausiert? (nach dem Umschalten kurz aufleuchten)
    if (!detail) {
      const flash = Math.max(0, Math.round((1 - (now - saverToggledAt) / 400) * 6) / 6)
      views[PER_PAGE] = { ...views[PER_PAGE], saverOff: saverPaused, push: Math.max(views[PER_PAGE].push ?? 0, flash) }
    }
    // Taste gehalten: Balken füllt sich bis zum langen Druck (bei Diensten danach ein zweiter bis zum doppelt langen)
    const q = (x) => Math.round(Math.max(0, Math.min(1, x)) * 20) / 20
    for (const [i, hold] of holds) {
      if (hold.fired) continue
      const e = now - hold.t0
      const k = (e - HOLD_BAR_AFTER_MS) / (LONG_PRESS_MS - HOLD_BAR_AFTER_MS)
      if (k <= 0) continue
      const labels = holdLabels(i)
      views[i] = {
        ...views[i],
        hold: q(k),
        hold2: hold.levels > 1 ? q((e - LONG_PRESS_MS) / LONG_PRESS_MS) : 0,
        holdLabel: hold.level >= 1 ? labels[hold.level - 1] : null,
      }
    }
    return views
  }

  // Ansicht wechseln (blättern, Detailseite auf/zu): die Tasten schieben sich zur Seite (dir -1: nach rechts)
  // mode 'slide': Blättern (Tasten 1–5 schieben sich); 'zoom': Detailseite auf (dir 1) bzw. zu (dir -1), alle 6 Tasten
  function switchView(change, dir = 1, mode = 'slide') {
    const prev = baseViews()
    change()
    pageTurn = { t0: Date.now(), prev, dir, mode }
  }

  function turnPage(to) {
    switchView(() => (page = to ?? (page + 1) % pageCount(config)))
    if (isStatsPage(config, page)) refreshMemory() // Übersicht gleich auffrischen
  }


  // ---- Detailseite: ein Dienst bzw. Container je Taste
  //   kind 'project':    die Dienste eines Projekts (langer Druck auf eine Projekttaste)
  //   kind 'containers': alle Container (Druck auf „Container“ in der Docker-Übersicht)

  const detailPages = () => Math.max(1, Math.ceil((detail.services?.length ?? 0) / PER_PAGE))
  const detailService = (index) => detail?.services?.[detail.sub * PER_PAGE + index]

  // Was die Detailseite anzeigt und wie sie auf Drücke reagiert
  function detailOps(d) {
    if (d.kind === 'containers') {
      return {
        title: 'Container',
        label: (svc) => svc.name,
        load: allContainers,
        stop: (svc) => containerStop(svc.id),
        start: (svc) => containerStart(svc.id),
        logs: (svc, title) => openContainerLogs(svc.id, { note: svc.note, title }),
        shell: (svc, title) => openContainerShell(svc.id, { title }),
      }
    }
    const entry = config.keys[d.n]
    if (!entry) return null // Platz inzwischen freigegeben
    return {
      title: entry.name,
      label: (svc) => `${entry.name}/${svc.service}`,
      load: () => projectServices(entry),
      stop: (svc) => serviceStop(entry, svc.service),
      start: (svc) => serviceStart(entry, svc.service),
      logs: (svc, title) => openLogs(entry, { service: svc.service, note: svc.note, title }),
      shell: (svc, title) => openShell(entry, svc.service, { title }),
    }
  }

  function openDetail(d) {
    switchView(() => (detail = { sub: 0, services: null, busy: new Map(), ...d }), 1, 'zoom')
    log(`${detailOps(detail).title}: Detailseite`)
    refreshDetail()
  }

  function closeDetail() {
    switchView(() => (detail = null), -1, 'zoom')
  }

  async function refreshDetail() {
    const d = detail
    if (!d || d.loading) return
    const ops = detailOps(d)
    if (!ops) return closeDetail()
    d.loading = true
    try {
      const services = await ops.load()
      if (detail === d) {
        d.services = services
        d.error = null
        if (d.sub >= detailPages()) d.sub = 0
      }
    } catch (err) {
      if (detail === d) d.error = err.detail ?? err.message
    } finally {
      d.loading = false
    }
    refreshMemory()
  }

  function detailViews(now) {
    const ops = detailOps(detail)
    if (!ops) {
      detail = null
      return pageViews(config, (n) => slots.get(n), page, { frame, now, docker })
    }
    const views = []
    for (let i = 0; i < PER_PAGE; i++) {
      if (!detail.services) {
        const first = detail.error ? { kind: 'error', name: ops.title, note: detail.error, text: 'Fehler' } : { kind: 'stopped', name: ops.title, text: 'lädt …' }
        views.push(i === 0 ? first : { kind: 'empty' })
        continue
      }
      const svc = detailService(i)
      views.push(svc ? serviceView(svc, now) : { kind: 'empty' })
    }
    if (detail.services?.length === 0) views[0] = { kind: 'stopped', name: ops.title, text: 'keine' }
    views.push({ kind: 'back', name: ops.title, sub: detail.sub, subs: detailPages() })
    return views
  }

  // Symbol wie bei den Projekten: ■ = Druck stoppt, ▶ = Druck startet. tag: Compose-Projekt (Containerliste)
  function serviceView(svc, now) {
    const name = svc.service
    const tag = svc.tag || undefined
    const action = detail.busy.get(svc.key)
    if (action) {
      return { kind: 'busy', name, tag, icon: 'spinner', frame: Math.floor(now / (1200 / SPINNER_STEPS)), text: action === 'stop' ? 'stoppt…' : 'startet…' }
    }
    const icon = serviceUp(svc) ? 'stop' : 'start'
    if (serviceFailing(svc)) {
      const text = svc.state === 'restarting' ? 'startet neu' : svc.health === 'unhealthy' ? 'ungesund' : `Exit ${svc.exitCode}`
      return { kind: svc.health === 'unhealthy' && svc.state === 'running' ? 'partial' : 'error', name, tag, note: svc.note || null, icon, text }
    }
    if (svc.state === 'running') {
      const mem = docker?.stats?.usage.get(svc.id?.slice(0, 12))
      return { kind: 'running', name, tag, icon, text: mem != null ? formatMemory(mem) : 'läuft' }
    }
    if (svc.state === 'exited') return { kind: 'stopped', name, tag, icon: 'start', text: 'fertig' }
    return { kind: 'stopped', name, tag, icon: 'start', text: svc.state === 'none' ? 'aus' : svc.state }
  }

  // Dienst/Container stoppen (läuft er) bzw. starten
  async function onServicePress(index) {
    const svc = detailService(index)
    const d = detail
    const ops = detailOps(d)
    if (!svc || !ops || d.busy.has(svc.key)) return
    const action = serviceUp(svc) ? 'stop' : 'up'
    const label = ops.label(svc)
    d.busy.set(svc.key, action)
    log(`${label}: ${action === 'stop' ? 'stoppen' : 'starten'} …`)
    try {
      await (action === 'stop' ? ops.stop(svc) : ops.start(svc))
      log(`${label}: fertig`)
    } catch (err) {
      log(`${label}: fehlgeschlagen: ${err.detail ?? err.message}`)
    }
    d.busy.delete(svc.key)
    refreshDetail()
    refreshAll() // die Projekttasten sollen den neuen Stand gleich zeigen
  }

  // Logs in einem Terminalfenster auf dem PC
  function showLogs(entry, { service, note } = {}) {
    const title = service ? `${entry.name} – ${service}` : `${entry.name} – Logs`
    openLogs(entry, { service, note, title })
      .then((bin) => log(`${title}: in ${bin} geöffnet`))
      .catch((err) => log(`${title}: Logs nicht geöffnet (${err.message})`))
  }

  // Dienst/Container: level 1 = Logs, level 2 = Shell
  function serviceLong(index, level) {
    const svc = detailService(index)
    const ops = detailOps(detail)
    if (!svc || !ops) return
    const label = ops.label(svc)
    if (level === 2 && svc.state !== 'running') return log(`${label}: läuft nicht, keine Shell möglich`)
    const title = `${label}${level === 2 ? ' (Shell)' : ''}`
    ;(level === 1 ? ops.logs(svc, title) : ops.shell(svc, title))
      .then((bin) => log(`${title}: ${level === 1 ? 'Logs' : 'Shell'} in ${bin} geöffnet`))
      .catch((err) => log(`${title}: nicht geöffnet (${err.message})`))
  }

  // ---- Bildschirmschoner von Hand an/aus (langer Druck auf die Blättertaste)

  function toggleSaverPause() {
    saverPaused = !saverPaused
    log(saverPaused ? 'Bildschirmschoner pausiert (startet nicht mehr von selbst, außer bei gesperrtem Bildschirm)' : 'Bildschirmschoner wieder automatisch')
    saverToggledAt = Date.now()
  }

  // Blättertaste doppelt lang: Bildschirmschoner sofort, mit dem nächsten Effekt (jedes Mal ein anderer, der Reihe
  // nach durch alle eingeschalteten). Er bleibt der Effekt, auch beim automatischen Start (bis zum Neustart).
  function switchSaver() {
    const list = EFFECTS.filter((e) => !config.screensaver.disabled.includes(e))
    const from = configuredEffect()
    const effect = list[(list.indexOf(from) + 1) % list.length] // „random“ oder abgeschaltet: von vorn
    picked = { effect, configEffect: config.screensaver.effect }
    forceSaver = true
    log(`Bildschirmschoner von Hand: ${effect} (gilt bis zum Neustart auch für den automatischen Start)`)
  }

  // ---- Tasten: was ein kurzer bzw. langer Druck bewirkt

  // Stufen beim Halten: laufende Dienste/Container auf der Detailseite haben zwei (lang = Logs, doppelt so lang = Shell)
  const shellable = (index) => detail && index !== KEY_COUNT - 1 && detailService(index)?.state === 'running'
  // Die Blättertaste (außerhalb der Detailseite) auch: lang = Schoner-Automatik an/aus, doppelt so lang = anderer Schoner
  const pagerHold = (index) => !detail && index === KEY_COUNT - 1
  const holdLevels = (index) => (shellable(index) || pagerHold(index) ? 2 : 1)
  const holdLabels = (index) =>
    shellable(index) ? ['Logs', 'Shell'] : pagerHold(index) ? [saverPaused ? 'Auto an' : 'Auto aus', 'Schoner'] : []

  // Hat die Taste gerade eine Aktion für lange Drücke? (Dann reagiert sie erst beim Loslassen.)
  function holdable(index) {
    if (index === KEY_COUNT - 1) return true
    if (detail) return Boolean(detailService(index))
    if (isStatsPage(config, page)) return false
    return Boolean(config.keys[slotOf(page, index)])
  }

  function onShort(index) {
    if (detail) {
      if (index !== KEY_COUNT - 1) return onServicePress(index).catch((e) => log(`Fehler: ${e.message}`))
      // Taste 6 kurz: durch die Seiten der Dienste blättern (nach der letzten wieder die erste); raus nur lang
      if (detailPages() > 1) switchView(() => (detail.sub = (detail.sub + 1) % detailPages()))
      return
    }
    if (index === KEY_COUNT - 1) return turnPage()
    if (isStatsPage(config, page)) {
      // Docker-Übersicht: „Container“ öffnet die Liste aller Container, der Rest ist nur zum Anschauen
      if (index === 0) openDetail({ kind: 'containers' })
      return
    }
    onPress(slotOf(page, index)).catch((e) => log(`Fehler: ${e.message}`))
  }

  // level 1 = lang, level 2 = doppelt so lang (nur Dienste)
  function onLong(index, level = 1) {
    if (detail) {
      if (index === KEY_COUNT - 1) return closeDetail()
      return serviceLong(index, level)
    }
    if (index === KEY_COUNT - 1) return level === 2 ? switchSaver() : toggleSaverPause()
    const n = slotOf(page, index)
    const entry = config.keys[n]
    if (!entry) return
    const s = slotState(n)
    // Rote Taste (Fehler): Logs auf dem PC öffnen, mit der Fehlermeldung oben drüber; sonst die Detailseite
    if (baseView(entry, s).kind === 'error') return showLogs(entry, { note: s.error?.detail ?? s.status?.detail })
    openDetail({ kind: 'project', n })
  }

  // Freie Tasten für die Katze: leere Plätze auf einer Projektseite (nicht auf Detailseite oder Docker-Übersicht).
  // Während eines Übergangs zählt schon die neue Ansicht, gezeichnet wird die Katze dort aber erst danach.
  function catKeys(views) {
    if (!config.freeKeyCat || detail || isStatsPage(config, page)) return new Set()
    return new Set(views.slice(0, PER_PAGE).flatMap((v, i) => (v.kind === 'empty' ? [i] : [])))
  }

  // Ansichten mit Laufschrift für zu lange Namen; scrolling: ob gerade einer durchläuft (dann schneller zeichnen)
  let scrolling = false
  function scrolledViews() {
    const now = Date.now()
    const views = currentViews().map((v) => withScroll(v, now))
    scrolling = views.some((v) => v.scroll)
    return views
  }

  async function paintKeys(d) {
    frame++
    const views = scrolledViews()
    buddyFree = catKeys(views)
    // Die Katze lebt weiter, auch wenn gerade keine Taste frei ist (dann läuft sie hinaus und kommt später wieder).
    // Gezeichnet über die Tastenbilder: auf freien Tasten immer, über belegten nur, solange sie unterwegs ist.
    let catImages = null
    let catOver = false
    if (config.freeKeyCat) {
      const cat = theCat()
      // unterwegs oder während einer Übergangsanimation (Blättern, Zoom): über den Tastenbildern zeichnen
      catOver = cat.effect.over() || (!cat.effect.gone() && views.some((v) => v.prev))
      if (catOver) catImages = catFrame(views.map((v) => drawKey(v))) // unterwegs: über den Tastenbildern
      else if (buddyFree.size && !cat.effect.gone()) catImages = catFrame() // nur auf freien (schwarzen) Tasten
      else catFrame(null, { hidden: true }) // draußen oder versteckt: nur die Uhr weiterlaufen lassen
    }
    for (let i = 0; i < KEY_COUNT; i++) {
      const view = views[i]
      if (catImages && ((buddyFree.has(i) && !view.prev) || catOver)) {
        if (buddyShown[i] && sameImage(catImages[i], buddyShown[i])) continue
        await d.fillKeyBuffer(i, catImages[i], { format: 'rgba' })
        buddyShown[i] = catImages[i]
        shown[i] = 'cat'
        continue
      }
      buddyShown[i] = null
      const signature = JSON.stringify(view)
      if (signature === shown[i]) continue
      await d.fillKeyBuffer(i, keyImage(view), { format: 'rgba' })
      shown[i] = signature
    }
  }

  async function paintScreensaver(d, s) {
    const t = Date.now() - s.started
    // Beim Abgang läuft der Effekt (die Katze) über den normalen Tastenbildern weiter.
    const under = s.leaving
      ? scrolledViews().map((v) => drawKey(v))
      : undefined
    const images = s.frame(t, under)
    for (let i = 0; i < KEY_COUNT; i++) {
      if (s.last[i] && sameImage(images[i], s.last[i])) continue // z. B. Uhr: meist ändert sich nur eine Taste
      await d.fillKeyBuffer(i, images[i], { format: 'rgba' })
      s.last[i] = images[i]
      s.writes++
    }
    s.frames++
    if (!fpsReported.has(s.name) && t >= 5_000) {
      fpsReported.add(s.name)
      const sec = t / 1000
      log(
        `Bildschirmschoner ${s.name}: ${(s.frames / sec).toFixed(1)} Bilder/s (Ziel ${config.screensaver.fps}), ` +
          `${(s.writes / sec).toFixed(1)} Tastenbilder/s gesendet`,
      )
    }
  }

  function endSaver() {
    saver = null
    // die Katze bleibt als Mitbewohner (oder kommt später herein) – mit freeKeyCat: false nur im Bildschirmschoner
    if (config.freeKeyCat) buddy?.setMode('companion')
    shown.fill(null) // Statusbilder komplett neu senden
    buddyShown.fill(null)
    log('Bildschirmschoner aus')
  }

  // Helligkeit: gesperrt → lockedBrightness, Bildschirmschoner → screensaver.brightness, sonst brightness
  let brightnessSet = null
  async function applyBrightness(d) {
    const want = displayOff() ? 0 : locked ? config.lockedBrightness : saver && !saver.leaving ? config.screensaver.brightness : config.brightness
    if (want === brightnessSet) return
    await d.setBrightness(want)
    brightnessSet = want
  }

  async function paint() {
    const d = deck
    if (!d) return
    try {
      if (!saver && saverWanted()) {
        saver = makeSaver(nextEffect(null))
        log(`Bildschirmschoner an (${saver.name})`)
      } else if (saver && !saver.leaving && !saverWanted()) {
        buddyFree = catKeys(baseViews()) // wohin die Katze beim Abgang gehen kann
        if (saver.leave()) saver.leaving = true // z. B. die Katze läuft noch aus dem Bild
        else endSaver()
      } else if (saver?.leaving && saver.done) {
        endSaver()
      } else if (saver && rotationDue()) {
        saver = makeSaver(nextEffect(saver.name), saver.last)
      }
      await applyBrightness(d)
      const off = displayOff()
      if (off !== wasOff) log(off ? `Display aus (${config.lockedOffMinutes} min gesperrt)` : 'Display wieder an')
      wasOff = off
      if (off) return // dunkel: nichts zeichnen (die Katze schläft einfach weiter, wo sie war)
      if (saver) await paintScreensaver(d, saver)
      else await paintKeys(d)
    } catch (err) {
      lostDeck(err)
    }
  }

  let painting = null // laufendes Zeichnen (beim Beenden abwarten, damit es das Abschiedsbild nicht übermalt)
  async function paintLoop() {
    for (;;) {
      const started = Date.now()
      painting = paint()
      await painting
      const animating = pageTurn || holds.size || scrolling || Date.now() - saverToggledAt < 400 || [...slots.values()].some((s) => s.busy || (s.reveal && Date.now() - s.reveal.t0 < s.reveal.dur))
      // Katze auf freien Tasten: so flüssig wie der Bildschirmschoner
      const catAround = config.freeKeyCat && (buddyFree.size || (buddy && !buddy.effect.gone()))
      const interval = displayOff() ? 200 : saver || catAround ? 1000 / config.screensaver.fps : animating ? ANIM_INTERVAL_MS : PAINT_INTERVAL_MS
      await sleep(Math.max(1, interval - (Date.now() - started)))
    }
  }

  async function connect() {
    if (connecting) return
    connecting = true
    let announced = false
    while (!deck) {
      let d
      try {
        const [info] = await listStreamDecks()
        if (info) {
          d = await openStreamDeck(info.path)
          d.on('down', (control) => {
            if (control.type !== 'button') return
            if (locked) {
              // Gesperrt: nichts starten oder stoppen, die Katze schläft weiter. Ist das Display aus, geht es wieder an.
              if (displayOff() || wokenAt) wokenAt = Date.now()
              else if (Date.now() - lockNoticeAt > 10_000) log('Bildschirm gesperrt: Taste ignoriert')
              lockNoticeAt = Date.now()
              return
            }
            const sleeping = saver !== null && !saver.leaving
            activity()
            if (sleeping) return // Der erste Druck weckt nur auf und löst nichts aus (beim Abgang sind die Tasten schon da).
            const index = control.index
            if (!holdable(index)) return onShort(index)
            // kurz = normale Aktion beim Loslassen, lang = onLong, sobald die Zeit erreicht ist
            // Eine Stufe: die lange Aktion kommt sofort nach LONG_PRESS_MS. Zwei Stufen: nach LONG_PRESS_MS ist
            // Stufe 1 erreicht (Loslassen = Logs), nach der doppelten Zeit kommt sofort Stufe 2 (Shell).
            const hold = { t0: Date.now(), levels: holdLevels(index), level: 0, fired: false }
            hold.timers = Array.from({ length: hold.levels }, (_, i) =>
              setTimeout(() => {
                hold.level = i + 1
                if (hold.level === hold.levels) {
                  hold.fired = true
                  onLong(index, hold.level)
                }
              }, LONG_PRESS_MS * (i + 1)),
            )
            holds.set(index, hold)
          })
          d.on('up', (control) => {
            if (control.type !== 'button') return
            const hold = holds.get(control.index)
            if (!hold) return // z. B. der Druck, der den Bildschirmschoner beendet hat
            holds.delete(control.index)
            hold.timers.forEach(clearTimeout)
            if (hold.fired || locked) return
            if (hold.level > 0) onLong(control.index, hold.level)
            else onShort(control.index)
          })
          d.on('error', lostDeck)
          await d.setBrightness(config.brightness)
          brightnessSet = config.brightness
          await d.clearPanel()
          shown.fill(null)
          buddyShown.fill(null)
          saver = null
          deckPath = info.path
          deck = d
          log(`Verbunden: ${d.PRODUCT_NAME}`)
        } else if (!announced) {
          log('Warte auf ein Stream Deck …')
          announced = true
        }
      } catch (err) {
        d?.close().catch(() => {})
        if (!announced) {
          log(`Stream Deck nicht nutzbar: ${err.message}`)
          announced = true
        }
      }
      if (!deck) await sleep(2000)
    }
    connecting = false
  }

  function lostDeck(err) {
    if (!deck) return
    log(`Verbindung zum Stream Deck verloren (${err?.message ?? err})`)
    const d = deck
    deck = null
    deckPath = null
    d.close().catch(() => {})
    connect()
  }

  async function pollLoop() {
    for (;;) {
      await refreshAll()
      refreshMemory()
      if (detail && !saver) refreshDetail()
      // Statuswechsel (Absturz, Start von außen …) beendet den Bildschirmschoner.
      const signature = JSON.stringify(Object.keys(config.keys).map((n) => slots.get(Number(n))?.status?.kind ?? null))
      if (lastStatusSignature !== null && signature !== lastStatusSignature && !locked) {
        if (saver) log('Status hat sich geändert, wecke auf')
        activity()
      }
      lastStatusSignature = signature
      // Abziehen fällt sonst erst beim nächsten Schreiben auf.
      if (deck && !(await listStreamDecks()).some((i) => i.path === deckPath)) lostDeck(new Error('Gerät abgezogen'))
      await sleep(config.pollSeconds * 1000)
    }
  }

  // config.json beobachten: Änderungen (auch per `set`) wirken ohne Neustart.
  let reloadTimer
  fs.watch(path.dirname(CONFIG_PATH), (_event, file) => {
    if (file !== path.basename(CONFIG_PATH)) return
    clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      let next
      try {
        next = loadConfig()
      } catch (err) {
        log(`config.json ignoriert: ${err.message}`)
        return
      }
      for (const [n, s] of slots) {
        if (!s.busy && JSON.stringify(next.keys[n]) !== JSON.stringify(config.keys[n])) {
          s.status = null
          s.error = null
        }
      }
      config = next
      activity()
      log('config.json neu geladen')
      for (const w of config.warnings ?? []) log(`config.json: ${w}`)
      refreshAll()
    }, 300)
  })

  const shutdown = async () => {
    log('Beende …')
    const d = deck
    deck = null // sonst gilt das Schließen als Verbindungsabbruch und löst einen Neuverbindungsversuch aus
    await painting?.catch(() => {})
    // Was nach dem Beenden zu sehen ist (config.json onExit): Abschiedsbild, schwarz oder das Elgato-Logo.
    // Es bleibt stehen, bis die App wieder startet oder das Deck zurückgesetzt wird (Ausstecken, Neustart).
    try {
      if (d && config.onExit === 'goodbye') {
        const { images } = goodbyeKeys()
        for (let i = 0; i < KEY_COUNT; i++) await d.fillKeyBuffer(i, images[i], { format: 'rgba' })
        await d.setBrightness(config.screensaver.brightness)
      } else if (d && config.onExit === 'off') {
        await d.setBrightness(0)
        await d.clearPanel()
      } else await d?.resetToLogo()
      await d?.close()
    } catch {}
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  const assigned = Object.entries(config.keys)
  if (PLUGINS.length) log(`Plugins: ${PLUGINS.map((p) => `${p.name} (${p.label})`).join(', ')}`)
  for (const w of config.warnings ?? []) log(`config.json: ${w}`)
  log(`${assigned.length} Taste(n) belegt${assigned.length ? ': ' + assigned.map(([n, e]) => `${n}=${e.name}`).join(', ') : ' – mit `node index.js set …` zuweisen'}`)
  connect()
  paintLoop()
  await pollLoop()
}

// ---------------------------------------------------------------- Befehle

function parseSlot(arg) {
  const n = Number(arg)
  if (!Number.isInteger(n) || n < 1 || n > MAX_SLOT) {
    throw new UsageError(`Platz muss 1–${MAX_SLOT} sein (1–5 Seite 1, 6–10 Seite 2 …), nicht "${arg ?? ''}"`)
  }
  return n
}

function cmdSet(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: 'string', short: 'n' },
      file: { type: 'string', short: 'f', multiple: true },
      // --env-file nimmt neueres Node (z. B. 26) selbst an sich, auch hinter dem Skriptnamen – darum gibt es --env / -e
      env: { type: 'string', short: 'e' },
      'env-file': { type: 'string' },
    },
  })
  const [slotArg, dirArg] = positionals
  const slot = parseSlot(slotArg)
  if (!dirArg) throw new UsageError('Projektverzeichnis fehlt')
  const dir = path.resolve(expandHome(dirArg))
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new UsageError(`${dir} ist kein Verzeichnis`)

  const files = values.file ?? []
  for (const f of files) {
    if (!fs.existsSync(path.resolve(dir, f))) throw new UsageError(`${f} gibt es in ${dir} nicht`)
  }
  if (!files.length && !DEFAULT_COMPOSE_FILES.some((f) => fs.existsSync(path.join(dir, f)))) {
    const found = findComposeLikeFiles(dir)
    let msg = `In ${dir} liegt keine compose.yaml oder docker-compose.yml.`
    if (found.length) msg += `\nGefunden: ${found.join(', ')}\nZum Beispiel: node index.js set ${slot} ${dirArg} --file ${found[0]}`
    throw new UsageError(msg)
  }
  const envFile = values.env ?? values['env-file']
  if (envFile && !fs.existsSync(path.resolve(dir, envFile))) throw new UsageError(`${envFile} gibt es in ${dir} nicht`)

  const raw = readRawConfig()
  raw.keys ??= {}
  raw.keys[slot] = {
    path: dir,
    ...(values.name && { name: values.name }),
    ...(files.length && { files }),
    ...(envFile && { envFile }),
  }
  writeRawConfig(raw)
  console.log(`Platz ${slot} (${slotLabel(slot)}) → ${values.name || path.basename(dir)}  (${dir})`)
}

function cmdUnset(argv) {
  const slot = parseSlot(argv[0])
  const raw = readRawConfig()
  if (!raw.keys?.[slot]) return console.log(`Platz ${slot} war nicht belegt`)
  delete raw.keys[slot]
  writeRawConfig(raw)
  console.log(`Platz ${slot} freigegeben`)
}

/** Status und Speicher aller belegten Plätze: { platz: { status, mem } } */
async function currentStatuses(config, docker) {
  const entries = await Promise.all(Object.entries(config.keys).map(async ([n, e]) => [n, { status: await getStatus(e) }]))
  const { usage } = docker?.stats ?? (await dockerStats())
  for (const [, st] of entries) st.mem = projectMemory(st.status, usage)
  return Object.fromEntries(entries)
}

async function cmdList() {
  const config = loadConfig()
  const states = await currentStatuses(config)
  const pages = pageCount(config)
  for (let p = 0; p < projectPages(config); p++) {
    console.log(`${p ? '\n' : ''}Seite ${p + 1}/${pages}`)
    for (let key = 0; key < PER_PAGE; key++) {
      const n = slotOf(p, key)
      const entry = config.keys[n]
      const label = `Platz ${String(n).padStart(2)} (Taste ${key + 1})`
      if (!entry) {
        console.log(`${label}  –`)
        continue
      }
      const view = viewFor(entry, states[n])
      const extra = [...entry.files.map((f) => `-f ${f}`), entry.envFile && `--env-file ${entry.envFile}`].filter(Boolean).join(' ')
      console.log(`${label}  ${entry.name.padEnd(18)} ${view.text.padEnd(12)} ${entry.path}${extra ? '  ' + extra : ''}`)
    }
  }
  console.log(`\nSeite ${pages}/${pages}  Docker-Übersicht: Container, RAM, CPU, größter Container, Plattenplatz`)
  console.log('Taste 6 (rechts unten) blättert')
}

async function cmdPreview(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { screensaver: { type: 'string', short: 's' }, page: { type: 'string' } },
  })
  const out = path.resolve(positionals[0] ?? 'preview.png')
  const config = loadConfig()
  const docker = await dockerSnapshot()
  const states = await currentStatuses(config, docker)
  let keys
  if (values.screensaver) {
    const saver = createScreensaver(parseEffect(values.screensaver))
    // Ein paar Sekunden vorlaufen lassen, damit z. B. der Ziffernregen das Bild füllt.
    for (let t = 0; t < 4000; t += 100) saver.frame(t)
    keys = saver.keyCanvases(4000)
  } else {
    const page = Number(values.page ?? 1) - 1
    if (!Number.isInteger(page) || page < 0 || page >= pageCount(config)) throw new UsageError(`--page muss 1–${pageCount(config)} sein`)
    keys = pageViews(config, (n) => states[n], page, { docker }).map((v) => drawKey(v))
  }
  fs.writeFileSync(out, previewPng(keys))
  console.log(`Vorschau gespeichert: ${out}`)
}

async function cmdWindow(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      effect: { type: 'string' },
      demo: { type: 'boolean' },
      port: { type: 'string', short: 'p' },
      scale: { type: 'string' },
      'no-open': { type: 'boolean' },
    },
  })
  const port = Number(values.port ?? 8765)
  const scale = Number(values.scale ?? 4)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError('--port muss 1–65535 sein')
  if (!(scale >= 1 && scale <= 8)) throw new UsageError('--scale muss 1–8 sein')
  let config = loadConfig()
  // Normale Tastenbilder mit echtem Status (nur angezeigt; ein Klick startet hier nie ein Projekt, Taste 6 blättert)
  let states = {}
  let docker = null
  const refresh = async () => {
    try {
      config = loadConfig()
      docker = await dockerSnapshot(docker)
      states = await currentStatuses(config, docker)
    } catch (err) {
      log('Status:', err.message)
    }
  }
  await refresh()
  setInterval(refresh, 5000)
  return runWindow({
    effect: parseEffect(values.effect),
    demo: values.demo ?? false,
    port,
    scale,
    open: !values['no-open'],
    config: () => config,
    pages: () => pageCount(config),
    keyCanvases: (page) => pageViews(config, (n) => states[n], page, { docker }).map((v) => drawKey(v)),
    log,
  })
}

const HELP = `Stream Deck Mini → Docker Compose

Tasten:   [1] [2] [3]       Tasten 1–5: Plätze der Seite (Seite 1: 1–5, Seite 2: 6–10 …)
          [4] [5] [⇥]       Taste 6: blättern; die letzte Seite zeigt Docker allgemein (Container, RAM, CPU …)
                            Taste 6 lang (0,7 s): Bildschirmschoner-Automatik aus/an (gesperrt kommt er trotzdem)
                            Taste 6 doppelt lang (1,4 s): Bildschirmschoner sofort, jedes Mal ein anderer Effekt;
                            der bleibt bis zum Neustart auch der Effekt für den automatischen Start
          Docker-Übersicht: „Container“ drücken → alle Container (zuletzt gestartete zuerst), Bedienung wie Dienste
          Projekt lang:     rote Taste → Logs im Konsole-Fenster, sonst Detailseite mit einem Dienst je Taste
                            (kurz = Dienst stoppen/starten, lang = seine Logs, doppelt so lang = Shell im Container;
                            Taste 6 kurz = blättern, lang = zurück)

Aufruf:  node index.js [befehl] [optionen]      (node index.js --help, -h oder help zeigt diese Hilfe)

  node index.js                      Dienst starten (Strg+C beendet)
        --screensaver-now            Bildschirmschoner sofort zeigen (zum Ausprobieren)
        --effect <name>              Effekt für diesen Lauf: ${EFFECTS.join(', ')}, random
        --demo                       Vorführung: alle Abläufe der Reihe nach, Tageszeit im Zeitraffer (cat)
  node index.js set <platz> <pfad>   Projekt auf einen Platz legen (1–5 Seite 1, 6–10 Seite 2 …)
        --name, -n <text>            Anzeigename (Standard: Ordnername)
        --file, -f <datei>           eigene Compose-Datei, mehrfach möglich
        --env, -e <datei>            Env-Datei für Compose (wie --env-file bei docker compose)
  node index.js unset <platz>        Platz freigeben
  node index.js list                 Belegung und aktuellen Status zeigen
  node index.js preview [datei.png]  Tasten als Bild rendern (ohne Gerät)
        --page <n>                   diese Seite (Standard 1)
        --screensaver, -s <effekt>   stattdessen einen Bildschirmschoner-Effekt rendern
  node index.js window               Tasten im Browser-Fenster zeigen (ohne Gerät, Klick = Tastendruck)
        --effect <name>, --demo      wie oben
        --port, -p <zahl>            Port (Standard 8765), --scale <1–8> Vergrößerung (Standard 4)
        --no-open                    Browser nicht selbst öffnen

Ein Druck: läuft nichts → docker compose up -d, läuft etwas → docker compose down.
Änderungen an config.json übernimmt der laufende Dienst automatisch.

Bildschirmschoner (config.json → "screensaver"): startet nach afterSeconds ohne Tastendruck
(0 = aus), dimmt auf brightness. Der erste Druck weckt nur auf, ein Statuswechsel weckt von selbst.
Weitere Einstellungen: effect (Name oder random), rotateSeconds (Wechsel bei random), disabled
(bei random überspringen), fps, catCalm (1 lebhaft … 3 sehr faul).
Helligkeit (0–100): brightness (Tasten), screensaver.brightness, lockedBrightness (Bildschirm gesperrt).
onExit: beim Beenden "goodbye" (Abschiedsbild, Standard), "off" (Display aus) oder "logo" (Elgato-Logo).
lockedOffMinutes (Standard 60, 0 = nie): so lange gesperrt, dann geht das Display ganz aus (bis zum Entsperren).
Ein Tastendruck schaltet es wieder ein, 2 Minuten nach dem letzten Druck geht es wieder aus.
freeKeyCat (true/false, Standard true): die Katze wohnt auch außerhalb des Bildschirmschoners auf freien Plätzen.
Laufende Projekte zeigen ihren Speicherverbrauch (alle Container zusammen) auf der Taste.

Bildschirm gesperrt (KDE/GNOME): Tasten aus, der Bildschirmschoner läuft (die Katze schläft),
nach dem Entsperren läuft er weiter, bis eine Taste gedrückt wird.

Beispiele:
  node index.js set 1 ~/projects/shop --name Shop
  node index.js --screensaver-now --effect cat --demo
  node index.js window --effect aquarium
  CAT_TIME=2026-12-24T20:00:00+01:00 node index.js preview -s cat`

// Ohne Befehl, aber mit Optionen (node index.js --screensaver-now) ist "start" gemeint.
// --help / -h bei jedem Befehl: Hilfe zeigen statt loslegen.
const argv = process.argv.slice(2)
const args = argv.some((a) => a === '--help' || a === '-h') ? ['help'] : argv
const [command, ...rest] = !args.length || args[0].startsWith('-') ? ['start', ...args] : args
const commands = {
  start: runDaemon,
  set: cmdSet,
  unset: cmdUnset,
  list: cmdList,
  preview: cmdPreview,
  window: cmdWindow,
  help: () => console.log(HELP),
}

try {
  const fn = commands[command]
  if (!fn) throw new UsageError(`Unbekannter Befehl "${command}"\n\n${HELP}`)
  await fn(rest)
} catch (err) {
  if (err instanceof UsageError || err instanceof ConfigError || err.code?.startsWith('ERR_PARSE_ARGS')) {
    console.error(err.message)
    process.exit(2)
  }
  throw err
}
