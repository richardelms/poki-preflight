/** How the game talks to the SDK from load to play. */
import { excerpt, sdkCalls, type RunEvidence } from '../evidence.js'
import type { Problem, Rule } from '../findings.js'

const REQUIREMENTS = 'https://developers.poki.com/guide/requirements-quality'
const HTML5 = 'https://developers.poki.com/guide/sdk-html5'

const each = (runs: RunEvidence[], find: (run: RunEvidence) => Problem[]): Problem[] =>
  runs.flatMap(run => find(run).map(problem => ({ run: run.id, ...problem })))

/** Input that counts as the player doing something. Moving the mouse does not. */
const isPlayerInput = (name: string): boolean => ['pointerdown', 'touchstart', 'keydown', 'click'].includes(name)

export const sdkRules: Rule[] = [
  {
    id: 'sdk.loaded',
    title: 'The game loads the Poki SDK.',
    source: { kind: 'doc', url: HTML5, quote: '<script src="https://game-cdn.poki.com/scripts/v2/poki-sdk.js"></script>' },
    fix: 'Load https://game-cdn.poki.com/scripts/v2/poki-sdk.js in index.html and call PokiSDK.init() before anything else.',
    check: ({ runs }) => ({
      exercised: runs.length > 0,
      problems: each(runs.filter(run => run.kind === 'passive'), run => {
        const requested = run.events.some(event => event.kind === 'request' && event.name === 'sdk')
        const init = sdkCalls(run, 'init').length > 0
        if (!requested) return [{ severity: 'fail', message: 'The page never requested the Poki SDK script.' }]
        if (!init) return [{ severity: 'fail', message: 'The SDK script loaded but PokiSDK.init() was never called.' }]
        return []
      })
    })
  },
  {
    id: 'sdk.loading-finished',
    title: 'gameLoadingFinished() is called once, when the game is ready to be played.',
    source: { kind: 'doc', url: 'https://developers.poki.com/guide/sdk-overview', quote: 'Startup | gameLoadingFinished() → gameplayStart()' },
    fix: 'Call PokiSDK.gameLoadingFinished() once, when loading is done and the game can take input.',
    check: ({ runs }) => ({
      exercised: runs.length > 0,
      problems: each(runs, run => {
        const calls = sdkCalls(run, 'gameLoadingFinished')
        if (calls.length === 0 && run.kind === 'passive') return [{ severity: 'fail', message: 'gameLoadingFinished() was never called.', key: 'never' }]
        if (calls.length > 1) return [{ severity: 'fail', message: `gameLoadingFinished() was called ${calls.length} times.`, key: 'repeated', evidence: { timeline: calls.map(call => `${(call.t / 1000).toFixed(2)}s  PokiSDK.gameLoadingFinished()`) } }]
        return []
      })
    })
  },
  {
    id: 'sdk.gameplay-start-on-input',
    title: 'The first gameplayStart() follows something the player did, never the page loading.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: "gameplayStart() must fire on the player's first input (not on load)." },
    fix: 'Call PokiSDK.gameplayStart() from the first click, tap or key press that starts play. Moving the mouse is not input.',
    check: ({ runs }) => {
      const started = runs.filter(run => sdkCalls(run, 'gameplayStart').length > 0)
      return {
        // A passive run that stays quiet is evidence too: nothing was pressed and play was not claimed.
        exercised: runs.some(run => run.kind === 'passive'),
        problems: each(started, run => {
          const first = sdkCalls(run, 'gameplayStart')[0]
          if (first === undefined) return []
          const input = run.events.some(event => event.kind === 'input' && event.t <= first.t && event.detail?.trusted === true && isPlayerInput(event.name))
          if (input) return []
          return [{ severity: 'fail', message: 'gameplayStart() was called before the player had pressed anything.', evidence: { timeline: excerpt(run, 0, first.t) } }]
        })
      }
    }
  },
  {
    id: 'sdk.no-repeated-events',
    title: 'gameplayStart() and gameplayStop() alternate: neither is called twice in a row.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: 'SDK events should not fire twice in succession.' },
    fix: 'Keep whether play is on in one place and call the SDK only when that changes.',
    check: ({ runs }) => {
      const withPlay = runs.filter(run => sdkCalls(run, 'gameplayStart', 'gameplayStop').length > 0)
      return {
        exercised: withPlay.length > 0,
        why: 'No run reached gameplay. Add "ready" steps to the config that start a game.',
        problems: each(withPlay, run => {
          const problems: Problem[] = []
          const calls = sdkCalls(run, 'gameplayStart', 'gameplayStop')
          calls.forEach((call, index) => {
            const previous = calls[index - 1]
            if (previous !== undefined && previous.name === call.name) {
              problems.push({ severity: 'fail', message: `${call.name}() was called twice in a row.`, key: call.name, evidence: { timeline: excerpt(run, previous.t, call.t) } })
            }
          })
          return problems
        })
      }
    }
  },
  {
    id: 'sdk.no-rapid-restart',
    title: 'gameplayStart() does not follow gameplayStop() within 50 ms.',
    source: { kind: 'sdk', note: "Poki's SDK counts a gameplayStart() within 50 ms of a gameplayStop() as a bad event; after ten, it ignores gameplayStart(), gameplayStop() and commercialBreak()." },
    fix: 'Do not stop and start play in the same frame. If nothing interrupted play, call neither.',
    check: ({ runs }) => {
      const withPlay = runs.filter(run => sdkCalls(run, 'gameplayStop').length > 0)
      return {
        exercised: withPlay.length > 0,
        why: 'No run stopped gameplay. Add a scenario that pauses or ends a round.',
        problems: each(withPlay, run => {
          const calls = sdkCalls(run, 'gameplayStart', 'gameplayStop')
          const problems: Problem[] = []
          calls.forEach((call, index) => {
            const previous = calls[index - 1]
            if (previous !== undefined && previous.name === 'gameplayStop' && call.name === 'gameplayStart' && call.t - previous.t < 50) {
              problems.push({ severity: 'warn', message: `gameplayStart() came ${Math.round(call.t - previous.t)} ms after gameplayStop().`, key: 'rapid', evidence: { timeline: excerpt(run, previous.t, call.t) } })
            }
          })
          return problems
        })
      }
    }
  },
  {
    id: 'sdk.measure-arguments',
    title: 'Every measure() call has arguments the SDK accepts.',
    source: { kind: 'sdk', url: 'https://developers.poki.com/guide/game-events', quote: 'Do not use / or ^ in category, what, or action.', note: 'The SDK script itself also requires the first two arguments, allows only A-Z, a-z, 0-9, space and - _ : . + |, and at most two numeric values across the three. It logs an error and drops the event otherwise.' },
    fix: 'Use fixed words for category, what and action. Put varying numbers into bands (for example "3-5s") instead of raw values.',
    check: ({ runs }) => {
      const measured = runs.filter(run => sdkCalls(run, 'measure').length > 0)
      return {
        exercised: measured.length > 0,
        why: 'The game never called PokiSDK.measure().',
        problems: each(measured, run => sdkCalls(run, 'measure')
          .filter(call => call.detail?.rejected !== undefined)
          .map(call => ({ severity: 'warn' as const, message: `measure(${(call.detail?.args as unknown[]).map(arg => JSON.stringify(arg)).join(', ')}) is dropped by the SDK: ${String(call.detail?.rejected)}.` })))
      }
    }
  }
]
