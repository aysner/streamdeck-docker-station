import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EFFECTS } from './screensaver.js'

export const CONFIG_PATH = path.join(import.meta.dirname, '..', 'config.json')
export const KEY_COUNT = 6 // Tasten am Gerät
export const PER_PAGE = 5 // Plätze je Seite auf den Tasten 1–5; Taste 6 (rechts unten) blättert immer
export const MAX_SLOT = 50 // höchstens 10 Projektseiten
/** Höchster belegter Platz */
const maxSlot = (keys) => Math.max(0, ...Object.keys(keys).map(Number))
/** Projektseiten: so viele, dass der höchste belegte Platz drauf ist (mindestens eine) */
export const projectPages = (config) => Math.max(1, Math.ceil(maxSlot(config.keys) / PER_PAGE))
/** Alle Seiten: die Projektseiten und als letzte die Docker-Übersicht */
export const pageCount = (config) => projectPages(config) + 1
export const isStatsPage = (config, page) => page === projectPages(config)
/** Platz auf Seite page (0, 1, …), Taste key (0–4) */
export const slotOf = (page, key) => page * PER_PAGE + key + 1
/** „Seite 2, Taste 3“ für Platz 8 */
export const slotLabel = (n) => `Seite ${Math.floor((n - 1) / PER_PAGE) + 1}, Taste ${((n - 1) % PER_PAGE) + 1}`
export const DEFAULT_COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml']

const DEFAULTS = {
  brightness: 70, // Tasten
  lockedBrightness: 30, // solange der Bildschirm gesperrt ist (dann läuft immer der Bildschirmschoner)
  lockedOffMinutes: 60, // so lange gesperrt, dann geht das Display ganz aus (Helligkeit 0); 0 = nie
  onExit: 'goodbye', // beim Beenden: 'goodbye' Abschiedsbild, 'off' Display aus, 'logo' Elgato-Logo
  freeKeyCat: true, // auf freien Tasten der normalen Ansicht lebt die Katze (schwarzer Hintergrund)
  pollSeconds: 5,
  // afterSeconds: 0 schaltet den Bildschirmschoner ab.
  // rotateSeconds: bei effect 'random' alle so viele Sekunden zum nächsten Effekt wechseln (0 = nie).
  // disabled: Effekte, die bei 'random' übersprungen werden.
  // catCalm: wie gemütlich die Katze ist – 1 lebhaft, 2 gemütlich, 3 sehr faul.
  screensaver: { afterSeconds: 300, effect: 'random', rotateSeconds: 10, disabled: [], brightness: 30, fps: 20, catCalm: 2 },
  keys: {},
}

/** Fehler in config.json – wird als kurze Meldung ausgegeben, nicht als Stacktrace. */
export class ConfigError extends Error {}

export function expandHome(p) {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p
}

export function readRawConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return structuredClone(DEFAULTS)
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
  } catch (err) {
    throw new ConfigError(`config.json ist kein gültiges JSON: ${err.message}`)
  }
}

export function writeRawConfig(raw) {
  // Erst in eine Temp-Datei schreiben, damit der laufende Dienst nie eine halbe Datei liest.
  const tmp = `${CONFIG_PATH}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n')
  fs.renameSync(tmp, CONFIG_PATH)
}

/** Liest config.json und liefert eine geprüfte, vereinheitlichte Fassung. Wirft bei Fehlern. */
export function loadConfig() {
  const raw = readRawConfig()
  const config = { ...DEFAULTS, ...raw, screensaver: { ...DEFAULTS.screensaver, ...raw.screensaver }, keys: {} }
  const saver = config.screensaver
  // Die Katze hieß eine Zeit lang „cat2“: alte Einstellungen meinen „cat“
  if (saver.effect === 'cat2') saver.effect = 'cat'
  if (Array.isArray(saver.disabled)) saver.disabled = [...new Set(saver.disabled.map((e) => (e === 'cat2' ? 'cat' : e)))]
  // Unbekannte Effekte (z. B. ein entferntes Plugin) brechen den Start nicht ab: Hinweis im Log, dann „random“
  config.warnings = []
  if (![...EFFECTS, 'random'].includes(saver.effect)) {
    config.warnings.push(`screensaver.effect "${saver.effect}" gibt es nicht (Plugin entfernt?) – nehme random (${[...EFFECTS, 'random'].join(', ')})`)
    saver.effect = 'random'
  }
  for (const [key, value] of [['brightness', config.brightness], ['lockedBrightness', config.lockedBrightness], ['screensaver.brightness', saver.brightness]]) {
    if (!(value >= 0 && value <= 100)) throw new ConfigError(`config.json: ${key} muss 0–100 sein`)
  }
  if (!(config.lockedOffMinutes >= 0)) throw new ConfigError('config.json: lockedOffMinutes muss ≥ 0 sein (0 = nie ausschalten)')
  if (!['goodbye', 'off', 'logo'].includes(config.onExit)) throw new ConfigError('config.json: onExit muss "goodbye", "off" oder "logo" sein')
  if (typeof config.freeKeyCat !== 'boolean') throw new ConfigError('config.json: freeKeyCat muss true oder false sein')
  if (!(saver.afterSeconds >= 0)) throw new ConfigError('config.json: screensaver.afterSeconds muss ≥ 0 sein')
  if (!(saver.fps >= 1 && saver.fps <= 60)) throw new ConfigError('config.json: screensaver.fps muss 1–60 sein')
  if (!(saver.rotateSeconds >= 0)) throw new ConfigError('config.json: screensaver.rotateSeconds muss ≥ 0 sein')
  if (![1, 2, 3].includes(saver.catCalm)) throw new ConfigError('config.json: screensaver.catCalm muss 1, 2 oder 3 sein')
  if (!Array.isArray(saver.disabled)) throw new ConfigError('config.json: screensaver.disabled muss eine Liste sein')
  const unknown = saver.disabled.filter((e) => !EFFECTS.includes(e))
  if (unknown.length) {
    config.warnings.push(`screensaver.disabled: ${unknown.join(', ')} gibt es nicht (Plugin entfernt?) – ignoriert`)
    saver.disabled = saver.disabled.filter((e) => EFFECTS.includes(e))
  }
  if (EFFECTS.every((e) => saver.disabled.includes(e))) {
    throw new ConfigError('config.json: screensaver.disabled schaltet alle Effekte ab – mindestens einer muss bleiben')
  }
  for (const [slot, entry] of Object.entries(raw.keys ?? {})) {
    const n = Number(slot)
    if (!Number.isInteger(n) || n < 1 || n > MAX_SLOT) {
      throw new ConfigError(`config.json: Platz "${slot}" gibt es nicht (erlaubt: 1–${MAX_SLOT}; 1–5 Seite 1, 6–10 Seite 2 …)`)
    }
    if (typeof entry?.path !== 'string' || !entry.path) {
      throw new ConfigError(`config.json: Taste ${slot} braucht ein "path"`)
    }
    const projectPath = path.resolve(expandHome(entry.path))
    config.keys[n] = {
      name: entry.name || path.basename(projectPath),
      path: projectPath,
      files: [entry.files ?? []].flat(),
      envFile: entry.envFile,
    }
  }
  return config
}

/** Compose-Dateien im Verzeichnis, um bei fehlender Standarddatei einen Hinweis geben zu können. */
export function findComposeLikeFiles(dir) {
  return fs.readdirSync(dir).filter((f) => /compose.*\.ya?ml$/i.test(f))
}
