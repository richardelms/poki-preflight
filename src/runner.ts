/**
 * Plans the runs a check needs and gathers their evidence: one that only loads the game, one with storage blocked,
 * one that gets into play, and one per scenario and ad outcome. Each run has a tab, storage and server of its own,
 * so they run side by side.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Browser } from './browser/chrome.js'
import { Session, sleep, VIEWPORTS, type Shot, type Viewport } from './browser/session.js'
import type { Config, Scenario } from './config.js'
import { breaks, type BuildEvidence, type Evidence, type Layout, type Offer, type RunEvidence, type RunKind } from './evidence.js'
import type { Build } from './package/open.js'
import { colourStats, crop, decodePng, encodePng } from './png.js'
import { runSteps, type Step, type StepResult } from './scenario.js'
import { serveBuild } from './serve.js'
import { formatEvent, type AdOutcome } from './timeline.js'

interface Plan {
  id: string
  kind: RunKind
  scenario?: Scenario
  ads: AdOutcome
  /** Steps taken once the game has loaded. */
  steps: Step[]
  blockStorage: boolean
  viewport?: string
  /** How long to watch after the last step. */
  dwellMs: number
  timeoutMs: number
}

export interface RunnerOptions {
  /** Where screenshots and timelines are written. */
  outDir: string
  /** Runs at once. */
  concurrency?: number
  /** Only these scenarios (by name), plus the runs that need no scenario. */
  only?: string[]
  onProgress?: (message: string) => void
}

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

export function planRuns (config: Config, only?: string[]): Plan[] {
  const plans: Plan[] = [
    { id: 'load', kind: 'passive', ads: 'fill', steps: [], blockStorage: false, dwellMs: 2500, timeoutMs: 20000 },
    { id: 'load-storage-blocked', kind: 'storage-blocked', ads: 'fill', steps: [], blockStorage: true, dwellMs: 1000, timeoutMs: 20000 }
  ]
  // The other sizes Poki frames a game at, and a phone both ways up: load only, to see that the page fits.
  for (const viewport of ['desktop-medium', 'desktop-small', 'phone-portrait', 'phone-landscape']) {
    plans.push({ id: `fit-${viewport}`, kind: 'viewport', ads: 'fill', steps: [], blockStorage: false, viewport, dwellMs: 1200, timeoutMs: 20000 })
  }
  const ready = config.ready ?? []
  if (ready.length > 0) plans.push({ id: 'play', kind: 'play', ads: 'fill', steps: ready, blockStorage: false, dwellMs: 2500, timeoutMs: 30000 })
  for (const scenario of config.scenarios ?? []) {
    if (only !== undefined && !only.includes(scenario.name)) continue
    const outcomes = scenario.ads ?? (scenario.expect === 'rewardedBreak' ? ['fill', 'no-fill'] as AdOutcome[] : ['fill'] as AdOutcome[])
    for (const ads of outcomes) {
      plans.push({
        id: `${slug(scenario.name)}${outcomes.length > 1 || ads !== 'fill' ? `-${ads}` : ''}`,
        kind: 'scenario',
        scenario,
        ads,
        steps: [...(scenario.from === 'menu' ? [] : ready), ...scenario.steps],
        blockStorage: false,
        dwellMs: 1500,
        timeoutMs: scenario.timeoutMs ?? 60000
      })
    }
  }
  return plans
}

/** A promise's value, or null if it takes longer than `ms`. The timer is cleared, so it never holds the process open. */
async function within<T> (promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

/** The piece of a screenshot that shows the thing pressed. */
function cropOf (shot: Shot, viewport: Viewport): { png: Buffer, colours: ReturnType<typeof colourStats> } | null {
  try {
    const image = decodePng(shot.png)
    const scale = image.width / viewport.width
    const box = shot.element?.rect as { x: number, y: number, width: number, height: number } | undefined
    const whole = box === undefined || shot.element?.canvas === true || box.width * box.height > viewport.width * viewport.height * 0.35
    // A control's own box, with a little of its surroundings; for a canvas, a button-sized area around the press.
    const area = whole
      ? { x: shot.x - 130, y: shot.y - 55, width: 260, height: 110 }
      : { x: box.x - 6, y: box.y - 6, width: box.width + 12, height: box.height + 12 }
    const piece = crop(image, { x: area.x * scale, y: area.y * scale, width: area.width * scale, height: area.height * scale })
    // Colour is read from the control itself, without the margin added for the picture.
    const inner = whole ? piece : crop(image, { x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale })
    return { png: encodePng(piece), colours: colourStats(inner) }
  } catch {
    return null
  }
}

async function runOne (browser: Browser, build: Build, config: Config, plan: Plan, options: RunnerOptions): Promise<RunEvidence> {
  const viewport = VIEWPORTS[plan.viewport ?? 'desktop-large'] as Viewport
  const dir = join(options.outDir, plan.id)
  mkdirSync(dir, { recursive: true })
  let session: Session | undefined
  const server = await serveBuild(build.dir, served => { if (served.status === 200) session?.served(served.path, served.bytes, served.at) })
  let steps: StepResult[] = []
  let loaded = false
  let screenshot: string | undefined
  try {
    session = await Session.open(browser, server, {
      viewport,
      ads: { commercial: plan.ads, rewarded: plan.ads },
      blockStorage: plan.blockStorage,
      ...(config.seed !== undefined ? { seed: config.seed } : {})
    })
    const active = session
    await active.navigate()
    loaded = await active.waitForSdk('gameLoadingFinished', config.loadTimeoutMs ?? 30000) !== null
    if (loaded && plan.steps.length > 0) {
      // A scenario that hangs (a scripted ad that never ends, a round that never finishes) is cut off, not waited on.
      const finished = await within(runSteps(active, plan.steps), plan.timeoutMs)
      if (finished === null) {
        active.note({ kind: 'note', name: `scenario cut off after ${plan.timeoutMs / 1000} s` })
        steps = [{ step: plan.steps.at(-1) as Step, ok: false, problem: `the scenario did not finish in ${plan.timeoutMs / 1000} s` }]
      } else {
        steps = finished
      }
      if (plan.ads !== 'hang') await active.waitForBreakEnd(12000)
    }
    await sleep(plan.dwellMs)
    const layout: Layout | null = await active.js('window.__pp ? window.__pp.layout() : null').catch(() => null)
    const png = await active.screenshot().catch(() => null)
    if (png !== null) { screenshot = join(dir, 'end.png'); writeFileSync(screenshot, png) }

    const events = active.timeline.sorted()
    const run: RunEvidence = {
      id: plan.id,
      kind: plan.kind,
      ...(plan.scenario !== undefined ? { scenario: plan.scenario.name } : {}),
      ...(plan.scenario?.expect !== undefined ? { expect: plan.scenario.expect } : {}),
      viewport: viewport.name,
      origin: server.origin,
      ads: plan.ads,
      events,
      steps,
      loaded,
      offers: [],
      ...(layout !== null ? { layout } : {}),
      ...(screenshot !== undefined ? { screenshot } : {})
    }

    // Each rewarded break is tied to the press that asked for it, and that press to the screenshot taken just before.
    for (const item of breaks(run)) {
      if (item.type !== 'rewarded' || item.trigger === null || item.trigger.ageMs > 5000 || item.trigger.element == null) continue
      const element = item.trigger.element
      const offer: Offer = { adId: item.id, selector: element.selector, text: element.text, canvas: element.canvas === true, pictures: element.pictures ?? 0, videoIcon: element.videoIcon === true }
      const shot = active.shots.filter(candidate => candidate.at <= item.requestedAt).at(-1)
      const piece = shot !== undefined ? cropOf(shot, viewport) : null
      if (piece !== null) {
        offer.crop = join(dir, `rewarded-button-${item.id}.png`)
        writeFileSync(offer.crop, piece.png)
        offer.colours = piece.colours
      }
      run.offers.push(offer)
    }

    run.timelineFile = join(dir, 'timeline.txt')
    writeFileSync(run.timelineFile, events.filter(event => !(event.kind === 'request' && event.name === 'local') && event.kind !== 'screen').map(formatEvent).join('\n') + '\n')
    writeFileSync(join(dir, 'timeline.json'), JSON.stringify(events, null, 1))
    return run
  } finally {
    await session?.close().catch(() => {})
    await server.close()
  }
}

export function buildEvidence (build: Build): BuildEvidence {
  const text: Record<string, string> = {}
  for (const file of build.files) {
    if (/\.(html|css)$/i.test(file.path) && file.bytes < 4 * 1024 * 1024) text[file.path] = readFileSync(join(build.dir, file.path), 'utf8')
  }
  return { source: build.source, files: build.files, totalBytes: build.totalBytes, ...(build.zipBytes !== undefined ? { zipBytes: build.zipBytes } : {}), text }
}

export async function gather (build: Build, config: Config, options: RunnerOptions): Promise<Evidence> {
  const plans = planRuns(config, options.only)
  const evidence: Evidence = { build: buildEvidence(build), runs: [] }
  if (!build.files.some(file => file.path === 'index.html')) return evidence
  mkdirSync(options.outDir, { recursive: true })
  const browser = await Browser.launch()
  const stop = (): void => { browser.kill(); process.exit(130) }
  process.once('SIGINT', stop)
  try {
    const queue = [...plans]
    const results = new Map<string, RunEvidence>()
    const worker = async (): Promise<void> => {
      for (let plan = queue.shift(); plan !== undefined; plan = queue.shift()) {
        options.onProgress?.(`run ${plan.id}`)
        try {
          results.set(plan.id, await runOne(browser, build, config, plan, options))
        } catch (error) {
          options.onProgress?.(`run ${plan.id} could not be completed: ${(error as Error).message}`)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 4, plans.length) }, worker))
    // In the order planned, whatever order they finished in.
    evidence.runs = plans.map(plan => results.get(plan.id)).filter((run): run is RunEvidence => run !== undefined)
  } finally {
    process.off('SIGINT', stop)
    await browser.close()
  }
  return evidence
}
