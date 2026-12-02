/**
 * A scenario is a short list of steps that gets the game somewhere a rule needs it to be: into play, to a pause,
 * to a rewarded offer. Steps are what a player does, and waiting is done on what the game tells the SDK.
 */
import { sleep, type Session, type Target } from './browser/session.js'

export type Step =
  /** Press an element or a point (a click, or a tap on a phone). */
  | { click: Target, timeoutMs?: number }
  /** Press a key, named by its `KeyboardEvent.code`. */
  | { press: string, holdMs?: number }
  /** Wait until the game calls this SDK method. */
  | { waitForSdk: string, timeoutMs?: number }
  /** Wait until an element is on screen. */
  | { waitFor: string, timeoutMs?: number }
  /** Wait until the ad break in progress is over. */
  | { waitForBreakEnd: true, timeoutMs?: number }
  | { waitMs: number }

export interface StepResult {
  step: Step
  ok: boolean
  /** Why it failed, in a sentence. */
  problem?: string
}

export function describeStep (step: Step): string {
  if ('click' in step) return `click ${'selector' in step.click ? step.click.selector : `(${step.click.x}, ${step.click.y})`}`
  if ('press' in step) return `press ${step.press}`
  if ('waitForSdk' in step) return `wait for PokiSDK.${step.waitForSdk}()`
  if ('waitFor' in step) return `wait for ${step.waitFor}`
  if ('waitForBreakEnd' in step) return 'wait for the ad break to end'
  return `wait ${step.waitMs} ms`
}

/** Runs steps in order and stops at the first that fails: what follows would be pressing at the wrong screen. */
export async function runSteps (session: Session, steps: Step[]): Promise<StepResult[]> {
  const results: StepResult[] = []
  for (const step of steps) {
    session.note({ kind: 'step', name: describeStep(step) })
    let problem: string | undefined
    if ('click' in step) {
      if (!await session.press(step.click, step.timeoutMs)) problem = `nothing to click: ${'selector' in step.click ? step.click.selector : 'that point'} never showed up`
    } else if ('press' in step) {
      await session.key(step.press, step.holdMs)
    } else if ('waitForSdk' in step) {
      if (await session.waitForSdk(step.waitForSdk, step.timeoutMs) === null) problem = `the game never called PokiSDK.${step.waitForSdk}()`
    } else if ('waitFor' in step) {
      if (await session.rect(step.waitFor, step.timeoutMs) === null) problem = `${step.waitFor} never showed up`
    } else if ('waitForBreakEnd' in step) {
      await session.waitForBreakEnd(step.timeoutMs)
    } else {
      await sleep(step.waitMs)
    }
    results.push({ step, ok: problem === undefined, ...(problem !== undefined ? { problem } : {}) })
    if (problem !== undefined) {
      session.note({ kind: 'note', name: `step failed: ${problem}` })
      break
    }
  }
  return results
}
