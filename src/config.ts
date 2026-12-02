/**
 * The per-game config: how to get into play, and the few places a rule needs to be shown (a pause, a replay, a
 * rewarded offer). Without one, only what can be seen by loading the game is checked.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Ignore } from './findings.js'
import type { Step } from './scenario.js'
import type { AdOutcome } from './timeline.js'

export const CONFIG_FILE = 'poki-preflight.json'

export interface Scenario {
  name: string
  /** Where it starts: from the first screen, or after the `ready` steps have started a game. Default `play`. */
  from?: 'menu' | 'play'
  steps: Step[]
  /** The break these steps are meant to reach. Makes a missing break a failure, not a warning. */
  expect?: 'commercialBreak' | 'rewardedBreak'
  /** What the ad does, once per run. Default: it plays; for a rewarded offer, also a run where there is none. */
  ads?: AdOutcome[]
  /** How long the whole scenario may take. Default 60 s. */
  timeoutMs?: number
}

export interface Config {
  /** The build folder or ZIP, relative to the config file. */
  build?: string
  /** Saved values (localStorage) every run starts with, for example to skip a tutorial. */
  seed?: Record<string, string>
  /** Steps from the first screen into play: usually one click on Play. */
  ready?: Step[]
  scenarios?: Scenario[]
  ignore?: Ignore[]
  /** How long to wait for gameLoadingFinished(). Default 30 s. */
  loadTimeoutMs?: number
}

const OUTCOMES = ['fill', 'no-fill', 'reject', 'hang', 'slow']
const STEP_KEYS = ['click', 'press', 'waitForSdk', 'waitFor', 'waitForBreakEnd', 'waitMs']

export class ConfigError extends Error {}

function checkSteps (steps: unknown, where: string): void {
  if (!Array.isArray(steps)) throw new ConfigError(`${where} must be a list of steps`)
  steps.forEach((step, index) => {
    const at = `${where}[${index}]`
    if (typeof step !== 'object' || step === null) throw new ConfigError(`${at} must be an object such as {"click": {"selector": "#play"}}`)
    const kind = STEP_KEYS.filter(key => key in step)
    if (kind.length !== 1) throw new ConfigError(`${at} must have exactly one of: ${STEP_KEYS.join(', ')}`)
    const record = step as Record<string, unknown>
    if ('click' in record) {
      const target = record.click as Record<string, unknown> | null
      const bySelector = typeof target?.selector === 'string'
      const byPoint = typeof target?.x === 'number' && typeof target?.y === 'number' && target.x >= 0 && target.x <= 1 && target.y >= 0 && target.y <= 1
      if (!bySelector && !byPoint) throw new ConfigError(`${at}.click must be {"selector": "..."} or {"x": 0..1, "y": 0..1} (a fraction of the frame)`)
    }
    for (const key of ['press', 'waitForSdk', 'waitFor']) if (key in record && typeof record[key] !== 'string') throw new ConfigError(`${at}.${key} must be a string`)
    if ('waitMs' in record && typeof record.waitMs !== 'number') throw new ConfigError(`${at}.waitMs must be a number`)
  })
}

export function validateConfig (value: unknown): Config {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ConfigError('The config must be a JSON object')
  const config = value as Config
  if (config.build !== undefined && typeof config.build !== 'string') throw new ConfigError('"build" must be a path')
  if (config.seed !== undefined && (typeof config.seed !== 'object' || Object.values(config.seed).some(item => typeof item !== 'string'))) throw new ConfigError('"seed" must map names to strings')
  if (config.ready !== undefined) checkSteps(config.ready, 'ready')
  const names = new Set<string>()
  for (const [index, scenario] of (config.scenarios ?? []).entries()) {
    const at = `scenarios[${index}]`
    if (typeof scenario.name !== 'string' || scenario.name === '') throw new ConfigError(`${at}.name is required`)
    if (names.has(scenario.name)) throw new ConfigError(`Two scenarios are named "${scenario.name}"`)
    names.add(scenario.name)
    checkSteps(scenario.steps, `${at}.steps`)
    if (scenario.from !== undefined && scenario.from !== 'menu' && scenario.from !== 'play') throw new ConfigError(`${at}.from must be "menu" or "play"`)
    if (scenario.expect !== undefined && scenario.expect !== 'commercialBreak' && scenario.expect !== 'rewardedBreak') throw new ConfigError(`${at}.expect must be "commercialBreak" or "rewardedBreak"`)
    for (const outcome of scenario.ads ?? []) if (!OUTCOMES.includes(outcome)) throw new ConfigError(`${at}.ads: "${String(outcome)}" is not one of ${OUTCOMES.join(', ')}`)
    if (scenario.from !== 'menu' && config.ready === undefined) throw new ConfigError(`${at} starts from play, so the config needs "ready" steps (or give the scenario "from": "menu")`)
  }
  for (const item of config.ignore ?? []) {
    if (typeof item.rule !== 'string' || typeof item.reason !== 'string' || item.reason.trim() === '') throw new ConfigError('Each "ignore" entry needs a "rule" and a "reason"')
  }
  return config
}

export interface LoadedConfig { config: Config, path: string | null, dir: string }

/** Reads the config named, or `poki-preflight.json` in the working folder if there is one. */
export function loadConfig (path: string | undefined, cwd = process.cwd()): LoadedConfig {
  const file = resolve(cwd, path ?? CONFIG_FILE)
  if (!existsSync(file)) {
    if (path !== undefined) throw new ConfigError(`No config at ${path}`)
    return { config: {}, path: null, dir: cwd }
  }
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { throw new ConfigError(`${file} is not valid JSON: ${(error as Error).message}`) }
  return { config: validateConfig(parsed), path: file, dir: dirname(file) }
}
