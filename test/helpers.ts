/** Timelines written by hand, so a rule can be tested without a browser. */
import type { BuildEvidence, Evidence, RunEvidence } from '../src/evidence.js'
import { judge, type RuleStatus } from '../src/findings.js'
import { RULES } from '../src/rules/index.js'
import type { TimelineEvent } from '../src/timeline.js'

export const ORIGIN = 'http://127.0.0.1:5000'

export const sdk = (t: number, name: string, ...args: unknown[]): TimelineEvent => ({ t, kind: 'sdk', name, detail: { args } })
export const input = (t: number, name = 'pointerdown', trusted = true): TimelineEvent => ({ t, kind: 'input', name, detail: { trusted, target: '#play' } })
export const audio = (t: number, name: 'on' | 'off'): TimelineEvent => ({ t, kind: 'audio', name, detail: {} })
export const external = (t: number, url: string): TimelineEvent => ({ t, kind: 'request', name: 'external', detail: { url, type: 'font' } })
export const error = (t: number, message: string): TimelineEvent => ({ t, kind: 'error', name: 'uncaught', detail: { message } })
export const links = (t: number, ...list: Array<{ href: string, resolved: string, text?: string }>): TimelineEvent =>
  ({ t, kind: 'screen', name: 'links', detail: { list: list.map(link => ({ selector: 'a', text: 'Link', ...link })) } })
export const animations = (t: number, ...list: Array<{ name: string, control: string | null }>): TimelineEvent =>
  ({ t, kind: 'screen', name: 'animations', detail: { list: list.map(item => ({ target: item.control ?? 'div', controlText: 'Button', ...item })) } })

/** A whole ad break as the fake SDK reports it. */
export function adBreak (t: number, type: 'commercial' | 'rewarded', options: { id?: number, outcome?: string, lengthMs?: number, trigger?: unknown } = {}): TimelineEvent[] {
  const id = options.id ?? 1
  const outcome = options.outcome ?? 'fill'
  const length = options.lengthMs ?? 1500
  const events: TimelineEvent[] = [
    sdk(t, type === 'rewarded' ? 'rewardedBreak' : 'commercialBreak', '[function]'),
    { t, kind: 'ad', name: 'requested', detail: { id, type, outcome, overlapping: false, trigger: options.trigger ?? null } }
  ]
  if (outcome === 'fill') {
    events.push({ t: t + 50, kind: 'ad', name: 'started', detail: { id, type } })
    events.push({ t: t + 50 + length, kind: 'ad', name: 'finished', detail: { id, type, outcome, result: type === 'rewarded' ? true : null } })
  } else if (outcome === 'no-fill') {
    events.push({ t: t + 100, kind: 'ad', name: 'finished', detail: { id, type, outcome, result: type === 'rewarded' ? false : null } })
  }
  return events
}

/** The start every well-behaved run shares: the SDK loads, the game loads. */
export const loaded = (): TimelineEvent[] => [
  { t: 10, kind: 'request', name: 'sdk', detail: { url: 'https://game-cdn.poki.com/scripts/v2/poki-sdk.js' } },
  sdk(100, 'init'),
  sdk(900, 'gameLoadingFinished')
]

export function run (events: TimelineEvent[], extra: Partial<RunEvidence> = {}): RunEvidence {
  return {
    id: 'run',
    kind: 'scenario',
    viewport: 'desktop-large',
    origin: ORIGIN,
    ads: 'fill',
    events: [...events].sort((a, b) => a.t - b.t),
    steps: [],
    loaded: true,
    offers: [],
    ...extra
  }
}

export const build = (extra: Partial<BuildEvidence> = {}): BuildEvidence => ({
  source: '/build',
  files: [{ path: 'index.html', bytes: 1000 }],
  totalBytes: 1000,
  text: { 'index.html': '<script src="./main.js"></script>' },
  ...extra
})

/** The status one rule ends with, given some runs. */
export function status (rule: string, runs: RunEvidence[], buildEvidence: BuildEvidence = build()): RuleStatus {
  const evidence: Evidence = { build: buildEvidence, runs }
  const report = judge(RULES, evidence).rules.find(item => item.id === rule)
  if (report === undefined) throw new Error(`No rule ${rule}`)
  return report.status
}

export function findings (rule: string, runs: RunEvidence[], buildEvidence: BuildEvidence = build()): string[] {
  return judge(RULES, { build: buildEvidence, runs }).findings.filter(finding => finding.rule === rule).map(finding => finding.message)
}
