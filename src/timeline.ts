/**
 * One run's evidence in the order it happened: what the game told the SDK, what the fake SDK did about ads, what
 * the player (the tool) pressed, whether sound was coming out, what was fetched and what went wrong.
 *
 * Rules read a timeline; they never touch the browser.
 */

export type AdOutcome = 'fill' | 'no-fill' | 'reject' | 'hang' | 'slow'
export type AdType = 'commercial' | 'rewarded'

export type EventKind =
  /** A call the game made on `PokiSDK`; `name` is the method. */
  | 'sdk'
  /** The fake SDK's side of a break: `requested`, `started`, `finished`. */
  | 'ad'
  /** Real input as the page saw it: `pointerdown`, `click`, `touchstart`, `keydown`. */
  | 'input'
  /** Sound coming out: `on`, `off`. */
  | 'audio'
  /** A fetch: `local`, `sdk`, `external`. */
  | 'request'
  /** An uncaught exception or a logged error. */
  | 'error'
  /** A scenario step the tool took. */
  | 'step'
  /** What is showing changed: `animations`, `links`, `text-after-no-reward`. */
  | 'screen'
  | 'note'

export interface TimelineEvent {
  /** Milliseconds since the page was opened. */
  t: number
  kind: EventKind
  name: string
  // What each kind carries is read where it is used.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  detail?: Record<string, any>
}

export class Timeline {
  readonly events: TimelineEvent[] = []
  private readonly waiters = new Set<() => void>()

  add (event: TimelineEvent): void {
    this.events.push(event)
    for (const waiter of [...this.waiters]) waiter()
  }

  /** In time order. Events arrive from the page and from the tool, so arrival order is close but not exact. */
  sorted (): TimelineEvent[] {
    return this.events.map((event, index) => ({ event, index }))
      .sort((a, b) => a.event.t - b.event.t || a.index - b.index)
      .map(item => item.event)
  }

  /**
   * The first event from arrival position `from` on that passes `test`, waiting up to `timeoutMs` for it.
   * Gives the event and the position after it, or null.
   */
  async next (from: number, test: (event: TimelineEvent) => boolean, timeoutMs: number): Promise<{ event: TimelineEvent, after: number } | null> {
    const find = (): { event: TimelineEvent, after: number } | null => {
      for (let index = from; index < this.events.length; index++) {
        const event = this.events[index]
        if (event !== undefined && test(event)) return { event, after: index + 1 }
      }
      return null
    }
    const found = find()
    if (found !== null) return found
    return await new Promise(resolve => {
      const check = (): void => {
        const hit = find()
        if (hit === null) return
        clearTimeout(timer)
        this.waiters.delete(check)
        resolve(hit)
      }
      const timer = setTimeout(() => { this.waiters.delete(check); resolve(null) }, timeoutMs)
      this.waiters.add(check)
    })
  }
}

/** A line per event, for people and for agents reading a run. */
export function formatEvent (event: TimelineEvent): string {
  const time = `${(event.t / 1000).toFixed(2).padStart(7)}s`
  const detail = event.detail ?? {}
  let rest = ''
  if (event.kind === 'sdk') {
    const args = Array.isArray(detail.args) ? detail.args.map((arg: unknown) => JSON.stringify(arg)).join(', ') : ''
    rest = `PokiSDK.${event.name}(${args})${detail.rejected !== undefined ? `  ← rejected: ${String(detail.rejected)}` : ''}`
  } else if (event.kind === 'ad') {
    rest = `ad ${event.name}: ${String(detail.type)}${detail.outcome !== undefined ? ` (${String(detail.outcome)})` : ''}${detail.result !== undefined ? ` → ${JSON.stringify(detail.result)}` : ''}`
  } else if (event.kind === 'input') {
    rest = `input ${event.name}${detail.key !== undefined ? ` ${String(detail.key)}` : ''}${detail.target !== undefined && detail.target !== '' ? ` on ${String(detail.target)}` : ''}${detail.trusted === false ? ' (untrusted)' : ''}`
  } else if (event.kind === 'audio') {
    rest = `sound ${event.name}`
  } else if (event.kind === 'request') {
    rest = `request ${event.name}: ${String(detail.url ?? detail.path ?? '')}`
  } else if (event.kind === 'error') {
    rest = `error: ${event.name}${detail.message !== undefined ? ` ${String(detail.message)}` : ''}`
  } else {
    rest = `${event.kind}: ${event.name}`
  }
  return `${time}  ${rest}`
}
