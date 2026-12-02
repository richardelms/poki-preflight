/**
 * What rules are given: the package as it would be uploaded, and each run's timeline. Gathering evidence is the
 * runner's job; rules are pure functions of it, so they can be tested without a browser.
 */
import type { BuildFile } from './package/open.js'
import type { ColourStats } from './png.js'
import type { StepResult } from './scenario.js'
import { formatEvent, type AdOutcome, type AdType, type TimelineEvent } from './timeline.js'

export interface BuildEvidence {
  source: string
  files: BuildFile[]
  totalBytes: number
  zipBytes?: number
  /** The text of every HTML and CSS file, by path. */
  text: Record<string, string>
}

export type RunKind = 'passive' | 'storage-blocked' | 'viewport' | 'play' | 'scenario'

/** How the page sat in its frame at the end of a run. */
export interface Layout {
  viewport: { width: number, height: number }
  /** The size of everything the page lays out: larger than the viewport means it scrolls. */
  scroll: { width: number, height: number }
  canvases: Array<{ x: number, y: number, width: number, height: number }>
}

/** What the thing pressed to ask for a rewarded break looked like. */
export interface Offer {
  adId: number
  selector: string
  text: string
  canvas: boolean
  pictures: number
  videoIcon: boolean
  /** A picture of it as it was just before the press, and what colours are in that picture. */
  crop?: string
  colours?: ColourStats
}

export interface RunEvidence {
  id: string
  kind: RunKind
  scenario?: string
  /** The break this scenario is there to reach, if it declares one. */
  expect?: 'commercialBreak' | 'rewardedBreak'
  viewport: string
  /** Where this run's copy of the build was served from, such as `http://127.0.0.1:5123`. */
  origin: string
  ads: AdOutcome
  /** In time order. */
  events: TimelineEvent[]
  steps: StepResult[]
  /** Whether `gameLoadingFinished` was seen before the run gave up waiting. */
  loaded: boolean
  offers: Offer[]
  layout?: Layout
  /** Paths of what the run left on disk. */
  screenshot?: string
  timelineFile?: string
}

export interface Evidence {
  build: BuildEvidence
  runs: RunEvidence[]
}

// ---------------------------------------------------------------- reading a timeline

export const sdkCalls = (run: RunEvidence, ...names: string[]): TimelineEvent[] =>
  run.events.filter(event => event.kind === 'sdk' && (names.length === 0 || names.includes(event.name)))

export interface Break {
  id: number
  type: AdType
  outcome: AdOutcome
  requestedAt: number
  startedAt?: number
  finishedAt?: number
  /** `true`/`false` for a rewarded break, `null` for a commercial one, `'rejected'` for a scripted failure. */
  result?: boolean | null | 'rejected'
  overlapping: boolean
  // What the page recorded about the press that asked for it.

  trigger: Record<string, any> | null
}

export function breaks (run: RunEvidence): Break[] {
  const found = new Map<number, Break>()
  for (const event of run.events) {
    if (event.kind !== 'ad' || event.detail === undefined) continue
    const detail = event.detail
    if (event.name === 'requested') {
      found.set(detail.id, { id: detail.id, type: detail.type, outcome: detail.outcome, requestedAt: event.t, overlapping: detail.overlapping === true, trigger: detail.trigger ?? null })
    }
    const known = found.get(detail.id)
    if (known === undefined) continue
    if (event.name === 'started') known.startedAt = event.t
    if (event.name === 'finished') { known.finishedAt = event.t; known.result = detail.result }
  }
  return [...found.values()]
}

/** Whether the game had told the SDK it was in play at a moment (the last of start and stop before it). */
export function playingAt (run: RunEvidence, t: number): boolean {
  let playing = false
  for (const event of run.events) {
    if (event.t > t) break
    if (event.kind !== 'sdk') continue
    if (event.name === 'gameplayStart') playing = true
    if (event.name === 'gameplayStop') playing = false
  }
  return playing
}

/** Events between two moments as lines, leaving out the chatter (analytics, the build's own files). */
export function excerpt (run: RunEvidence, from: number, to: number, limit = 14): string[] {
  const lines = run.events
    .filter(event => event.t >= from && event.t <= to)
    .filter(event => !(event.kind === 'sdk' && event.name === 'measure') && !(event.kind === 'request' && event.name === 'local') && event.kind !== 'screen')
    .map(formatEvent)
  return lines.length <= limit ? lines : [...lines.slice(0, limit - 1), `… ${lines.length - limit + 1} more`]
}
