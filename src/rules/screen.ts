/** What a player sees and can press outside play: links, and buttons that move to draw the eye. */
import { breaks, playingAt, sdkCalls, type RunEvidence } from '../evidence.js'
import type { Problem, Rule } from '../findings.js'

const REQUIREMENTS = 'https://developers.poki.com/guide/requirements-quality'

const each = (runs: RunEvidence[], find: (run: RunEvidence) => Problem[]): Problem[] =>
  runs.flatMap(run => find(run).map(problem => ({ run: run.id, ...problem })))

interface Link { selector: string, href: string, resolved: string, text: string }

/** Every link a player could see at some moment of a run, once each. */
function linksSeen (run: RunEvidence): Link[] {
  const seen = new Map<string, Link>()
  for (const event of run.events) {
    if (event.kind !== 'screen' || event.name !== 'links') continue
    for (const link of (event.detail?.list ?? []) as Link[]) seen.set(`${link.selector}=${link.href}`, link)
  }
  return [...seen.values()]
}

const isWebLink = (link: Link): boolean => /^https?:/i.test(link.resolved) && !link.href.startsWith('#')

export const screenRules: Rule[] = [
  {
    id: 'links.into-package',
    title: 'No link a player can press opens a file from the game package.',
    source: {
      kind: 'qa',
      note: 'Poki serves a game\'s files only inside its own frame. A link to a page in the package opens a new tab that says "Sorry, you have been blocked". Raised by Poki QA on Crown City 1.0.6, whose privacy link pointed at ./privacy.html.'
    },
    fix: 'Host the page somewhere public (a privacy policy, for example) and open that address with PokiSDK.openExternalLink(url).',
    check: ({ runs }) => {
      const withLinks = runs.filter(run => linksSeen(run).length > 0)
      return {
        exercised: runs.length > 0,
        problems: each(withLinks, run => {
          return linksSeen(run)
            .filter(link => isWebLink(link) && link.resolved.startsWith(`${run.origin}/`))
            .map(link => ({ severity: 'fail' as const, message: `The link "${link.text !== '' ? link.text : link.href}" opens ${link.href}, a file inside the package.`, key: link.href, evidence: { selector: link.selector, url: link.href } }))
        })
      }
    }
  },
  {
    id: 'links.external-via-sdk',
    title: 'Links that leave the game open through PokiSDK.openExternalLink().',
    source: { kind: 'doc', url: REQUIREMENTS, quote: 'Any buttons that open external links when clicked (for example opening a YouTube channel or Discord community page) are required to fire the following SDK rather than directly leading to the URL.' },
    fix: 'Handle the click yourself: preventDefault(), then PokiSDK.openExternalLink(url).',
    check: ({ runs }) => {
      const withLinks = runs.filter(run => linksSeen(run).length > 0)
      return {
        exercised: runs.length > 0,
        problems: each(withLinks, run => {
          const opened = new Set(sdkCalls(run, 'openExternalLink').map(call => String((call.detail?.args as unknown[] | undefined)?.[0] ?? '')))
          return linksSeen(run)
            .filter(link => isWebLink(link) && !link.resolved.startsWith(`${run.origin}/`) && !opened.has(link.resolved))
            // The tool does not press it, so it cannot see whether a click handler hands the address to the SDK.
            .map(link => ({ severity: 'warn' as const, message: `The link "${link.text !== '' ? link.text : link.href}" is a plain <a href> to ${link.resolved}. Check that pressing it calls PokiSDK.openExternalLink().`, key: link.resolved, evidence: { selector: link.selector, url: link.resolved } }))
        })
      }
    }
  },
  {
    id: 'display.fits-frame',
    title: 'The game fills its frame without scrolling at Poki\'s three desktop sizes and on a phone.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: '16:9 aspect ratio. Your game must scale to cover the full canvas. Scale proportionally to 640x360, 836x470, or 1031x580.' },
    fix: 'Size the game to the window, not to fixed pixels: fill 100% of the width and height, keep overflow hidden on html and body, and re-lay out on resize.',
    check: ({ runs }) => {
      const measured = runs.filter(run => run.layout !== undefined && run.loaded && (run.kind === 'viewport' || run.kind === 'passive'))
      return {
        exercised: measured.length > 0,
        why: 'No run finished loading.',
        problems: each(measured, run => {
          const layout = run.layout
          if (layout === undefined) return []
          const { viewport, scroll } = layout
          const problems: Problem[] = []
          const image = run.screenshot !== undefined ? { image: run.screenshot } : {}
          if (scroll.width > viewport.width + 1 || scroll.height > viewport.height + 1) {
            problems.push({ severity: 'fail', message: `At ${viewport.width}×${viewport.height} (${run.viewport}) the page is ${scroll.width}×${scroll.height}, so it scrolls.`, key: `scroll:${run.viewport}`, evidence: { ...image, details: { viewport, page: scroll } } })
          }
          const cut = layout.canvases.find(canvas => canvas.x + canvas.width > viewport.width + 1 || canvas.y + canvas.height > viewport.height + 1 || canvas.x < -1 || canvas.y < -1)
          if (cut !== undefined) {
            problems.push({ severity: 'warn', message: `At ${viewport.width}×${viewport.height} (${run.viewport}) a canvas runs outside the frame, so part of the game may be cut off.`, key: `cut:${run.viewport}`, evidence: { ...image, question: 'Is anything the player needs cut off at the edges of this screenshot?', details: { viewport, canvas: cut } } })
          }
          return problems
        })
      }
    }
  },
  {
    id: 'ui.still-buttons',
    title: 'Buttons do not pulse or move endlessly on menus, pause and results screens.',
    source: {
      kind: 'qa',
      url: REQUIREMENTS,
      quote: 'must never be positioned to trick the player into clicking them',
      note: 'Not a rule in the public guide. Poki QA asked Crown City 1.0.5 to stop its results buttons (a rewarded offer and Shop) from pulsing.'
    },
    fix: 'Remove endless animations from buttons shown while play is stopped, above all from rewarded offers. A one-off entrance animation is fine.',
    check: ({ runs }) => {
      const loaded = runs.filter(run => run.loaded)
      return {
        exercised: loaded.length > 0,
        why: 'No run finished loading.',
        problems: each(loaded, run => {
          const loadedAt = sdkCalls(run, 'gameLoadingFinished')[0]?.t ?? 0
          const offers = new Set(run.offers.map(offer => offer.selector))
          const inBreak = (t: number): boolean => breaks(run).some(item => t >= item.requestedAt && t <= (item.finishedAt ?? Infinity))
          const problems: Problem[] = []
          const snapshots = run.events.filter(event => event.kind === 'screen' && event.name === 'animations')
          snapshots.forEach((snapshot, index) => {
            // What the snapshot shows holds until the next one; it counts if play was stopped at any point in that time.
            const until = snapshots[index + 1]?.t ?? run.events.at(-1)?.t ?? snapshot.t
            const stops = [snapshot.t, ...sdkCalls(run, 'gameplayStop').map(call => call.t + 1).filter(t => t > snapshot.t && t < until)]
            const stopped = snapshot.t >= loadedAt && stops.some(t => !playingAt(run, t) && !inBreak(t))
            if (!stopped) return
            for (const animation of (snapshot.detail?.list ?? []) as Array<{ name: string, target: string, control: string | null, controlText: string | null }>) {
              if (animation.control === null) continue
              const rewarded = offers.has(animation.control)
              problems.push({
                severity: 'warn',
                message: `${rewarded ? 'The rewarded button' : 'The button'} ${animation.control}${animation.controlText !== null && animation.controlText !== '' ? ` "${animation.controlText}"` : ''} animates endlessly while play is stopped (animation "${animation.name}").`,
                key: `${animation.control}:${animation.name}`,
                evidence: { selector: animation.target, details: { animation: animation.name } }
              })
            }
          })
          return problems
        })
      }
    }
  }
]
