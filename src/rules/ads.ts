/** Ad breaks: when one is asked for, and how the game behaves while it runs. */
import { breaks, excerpt, playingAt, sdkCalls, type RunEvidence } from '../evidence.js'
import type { Problem, Rule } from '../findings.js'

const REQUIREMENTS = 'https://developers.poki.com/guide/requirements-quality'
const OVERVIEW = 'https://developers.poki.com/guide/sdk-overview'
const HTML5 = 'https://developers.poki.com/guide/sdk-html5'

const each = (runs: RunEvidence[], find: (run: RunEvidence) => Problem[]): Problem[] =>
  runs.flatMap(run => find(run).map(problem => ({ run: run.id, ...problem })))

/** Whether sound was coming out at any moment between two times. */
function audibleBetween (run: RunEvidence, from: number, to: number): boolean {
  let audible = false
  for (const event of run.events) {
    if (event.kind !== 'audio') continue
    if (event.t <= from) { audible = event.name === 'on'; continue }
    if (event.t > to) break
    if (event.name === 'on') return true
  }
  return audible
}

export const adRules: Rule[] = [
  {
    id: 'ads.break-before-resume',
    title: 'When play resumes after a stop (unpause, respawn, next level, replay), a commercial break is asked for first.',
    source: {
      kind: 'doc',
      url: OVERVIEW,
      quote: 'Pause / unpause | gameplayStop() → commercialBreak() → gameplayStart()',
      note: 'The same order is given for "Death and restart" and "Next level". Poki decides whether an ad actually plays. Raised by Poki QA on Crown City 1.0.4, which resumed after a pause and after a respawn with no break.'
    },
    fix: 'Before every gameplayStart() that follows a gameplayStop(), await PokiSDK.commercialBreak() and keep the game held and muted until it resolves.',
    check: ({ runs }) => {
      const resumed = runs.filter(run => {
        const calls = sdkCalls(run, 'gameplayStart', 'gameplayStop')
        return calls.some((call, index) => call.name === 'gameplayStart' && calls[index - 1]?.name === 'gameplayStop')
      })
      const expecting = runs.filter(run => run.expect === 'commercialBreak')
      return {
        exercised: resumed.length > 0 || expecting.length > 0,
        why: 'No run stopped play and resumed it. Add a scenario that pauses and unpauses, or finishes a round and replays.',
        problems: [
          ...each(resumed, run => {
            const problems: Problem[] = []
            const calls = sdkCalls(run, 'gameplayStart', 'gameplayStop', 'commercialBreak', 'rewardedBreak')
            calls.forEach((call, index) => {
              const previous = calls[index - 1]
              if (call.name !== 'gameplayStart' || previous?.name !== 'gameplayStop') return
              problems.push({
                // A scenario that says "this is a break point" makes it certain; otherwise the stop may have been one that needs no ad.
                severity: run.expect === 'commercialBreak' ? 'fail' : 'warn',
                message: 'Play resumed after a stop without asking for a commercial break.',
                key: 'resume',
                evidence: { timeline: excerpt(run, previous.t - 400, call.t + 100) }
              })
            })
            return problems
          }),
          ...each(expecting.filter(run => !resumed.includes(run)), run => {
            if (sdkCalls(run, 'commercialBreak').length > 0) return []
            const failed = run.steps.find(step => !step.ok)
            if (failed !== undefined) return [{ severity: 'review', message: `Scenario "${run.scenario ?? run.id}" did not finish, so its commercial break could not be checked: ${failed.problem ?? 'a step failed'}.`, key: `unfinished:${run.scenario ?? run.id}` }]
            return [{ severity: 'fail', message: `Scenario "${run.scenario ?? run.id}" is a break point, but commercialBreak() was never called.`, key: `expected:${run.scenario ?? run.id}`, evidence: { timeline: excerpt(run, 0, Infinity) } }]
          })
        ]
      }
    }
  },
  {
    id: 'ads.stop-before-break',
    title: 'Play is stopped before a break is asked for.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: 'gameplayStop() must fire on any gameplay interruption (pause, menu open, level end, cutscene).' },
    fix: 'Call PokiSDK.gameplayStop() before commercialBreak() or rewardedBreak() whenever the break interrupts play.',
    check: ({ runs }) => {
      const withBreaks = runs.filter(run => breaks(run).length > 0)
      return {
        exercised: withBreaks.length > 0,
        why: 'No run asked for an ad break.',
        problems: each(withBreaks, run => breaks(run)
          .filter(item => playingAt(run, item.requestedAt))
          .map(item => ({ severity: 'fail' as const, message: `${item.type === 'rewarded' ? 'rewardedBreak' : 'commercialBreak'}() was called while the game still reported play as running.`, key: item.type, evidence: { timeline: excerpt(run, item.requestedAt - 1500, item.requestedAt + 50) } })))
      }
    }
  },
  {
    id: 'ads.no-events-during-break',
    title: 'No gameplay events and no second break while a break is running.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: 'It should not be possible to fire any SDK events during midrolls or rewarded videos.' },
    fix: 'Hold the game until the break promise resolves: no gameplayStart(), gameplayStop() or further breaks before then, whatever the player presses or the tab does.',
    check: ({ runs }) => {
      const withBreaks = runs.filter(run => breaks(run).some(item => item.finishedAt !== undefined))
      return {
        exercised: withBreaks.length > 0,
        why: 'No run asked for an ad break.',
        problems: each(withBreaks, run => breaks(run).flatMap(item => {
          const end = item.finishedAt ?? Infinity
          const during = sdkCalls(run, 'gameplayStart', 'gameplayStop', 'commercialBreak', 'rewardedBreak').filter(call => call.t > item.requestedAt && call.t < end)
          if (during.length === 0) return []
          return [{ severity: 'fail' as const, message: `${[...new Set(during.map(call => `${call.name}()`))].join(', ')} called while a ${item.type} break was running.`, evidence: { timeline: excerpt(run, item.requestedAt, Number.isFinite(end) ? end : item.requestedAt + 5000) } }]
        }))
      }
    }
  },
  {
    id: 'ads.silent-during-break',
    title: 'The game makes no sound while an ad plays.',
    source: { kind: 'doc', url: HTML5, quote: "Make sure that audio and keyboard input are disabled during commercial breaks, so that the game doesn't interfere with the ad" },
    fix: 'Mute or suspend all game audio when a break is asked for and restore it when the promise resolves.',
    check: ({ runs }) => {
      // Only breaks in which an ad actually played, in runs where the game is known to make sound at all.
      const judged = runs.filter(run => run.events.some(event => event.kind === 'audio' && event.name === 'on') && breaks(run).some(item => item.startedAt !== undefined && item.finishedAt !== undefined))
      return {
        exercised: judged.length > 0,
        why: 'No run had both sound and an ad that played. Add a scenario that reaches a break after the game has made sound.',
        problems: each(judged, run => breaks(run).flatMap(item => {
          if (item.startedAt === undefined || item.finishedAt === undefined) return []
          // Half a second of grace for a fade-out.
          if (!audibleBetween(run, item.startedAt + 500, item.finishedAt)) return []
          return [{ severity: 'fail' as const, message: `The game was still making sound during a ${item.type} break.`, key: item.type, evidence: { timeline: excerpt(run, item.requestedAt - 200, item.finishedAt + 100) } }]
        }))
      }
    }
  }
]
