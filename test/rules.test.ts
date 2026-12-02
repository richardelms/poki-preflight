import { describe, expect, it } from 'vitest'
import type { Offer } from '../src/evidence.js'
import { adBreak, animations, audio, build, error, external, findings, input, links, loaded, ORIGIN, run, sdk, status } from './helpers.js'

const playing = () => [...loaded(), input(1000), sdk(1010, 'gameplayStart')]

describe('sdk', () => {
  it('fails when the SDK script is never requested', () => {
    expect(status('sdk.loaded', [run([], { kind: 'passive' })])).toBe('fail')
    expect(status('sdk.loaded', [run(loaded(), { kind: 'passive' })])).toBe('pass')
  })

  it('wants gameLoadingFinished exactly once', () => {
    expect(status('sdk.loading-finished', [run([sdk(100, 'init')], { kind: 'passive', loaded: false })])).toBe('fail')
    expect(status('sdk.loading-finished', [run([...loaded(), sdk(950, 'gameLoadingFinished')])])).toBe('fail')
    expect(status('sdk.loading-finished', [run(loaded(), { kind: 'passive' })])).toBe('pass')
  })

  it('fails a gameplayStart that no input came before', () => {
    expect(status('sdk.gameplay-start-on-input', [run([...loaded(), sdk(1010, 'gameplayStart')], { kind: 'passive' })])).toBe('fail')
    expect(status('sdk.gameplay-start-on-input', [run(playing(), { kind: 'passive' })])).toBe('pass')
  })

  it('does not count untrusted input or a moving mouse as the player', () => {
    expect(status('sdk.gameplay-start-on-input', [run([...loaded(), input(1000, 'pointerdown', false), sdk(1010, 'gameplayStart')], { kind: 'passive' })])).toBe('fail')
    expect(status('sdk.gameplay-start-on-input', [run([...loaded(), input(1000, 'mousemove'), sdk(1010, 'gameplayStart')], { kind: 'passive' })])).toBe('fail')
  })

  it('fails the same event twice in a row', () => {
    expect(status('sdk.no-repeated-events', [run([...playing(), sdk(2000, 'gameplayStart')])])).toBe('fail')
    expect(status('sdk.no-repeated-events', [run([...playing(), sdk(2000, 'gameplayStop'), sdk(2500, 'gameplayStop')])])).toBe('fail')
    expect(status('sdk.no-repeated-events', [run([...playing(), sdk(2000, 'gameplayStop')])])).toBe('pass')
    expect(status('sdk.no-repeated-events', [run(loaded())])).toBe('not-checked')
  })

  it('warns on a start within 50 ms of a stop', () => {
    expect(status('sdk.no-rapid-restart', [run([...playing(), sdk(2000, 'gameplayStop'), sdk(2020, 'gameplayStart')])])).toBe('warn')
    expect(status('sdk.no-rapid-restart', [run([...playing(), sdk(2000, 'gameplayStop'), sdk(2400, 'gameplayStart')])])).toBe('pass')
  })

  it('reports measure calls the SDK would drop', () => {
    const dropped = { t: 1200, kind: 'sdk' as const, name: 'measure', detail: { args: ['level/1', 'x', 'y'], rejected: 'arguments may only contain…' } }
    expect(status('sdk.measure-arguments', [run([...loaded(), dropped])])).toBe('warn')
    expect(status('sdk.measure-arguments', [run([...loaded(), sdk(1200, 'measure', 'game', 'level', 'start')])])).toBe('pass')
    expect(status('sdk.measure-arguments', [run(loaded())])).toBe('not-checked')
  })
})

describe('ads', () => {
  const pauseThenResume = [...playing(), sdk(3000, 'gameplayStop'), sdk(3600, 'gameplayStart')]
  const pauseBreakResume = [...playing(), sdk(3000, 'gameplayStop'), ...adBreak(3600, 'commercial'), sdk(5200, 'gameplayStart')]

  it('warns when play resumes with no break, and fails when the scenario is a declared break point', () => {
    expect(status('ads.break-before-resume', [run(pauseThenResume)])).toBe('warn')
    expect(status('ads.break-before-resume', [run(pauseThenResume, { expect: 'commercialBreak' })])).toBe('fail')
    expect(status('ads.break-before-resume', [run(pauseBreakResume, { expect: 'commercialBreak' })])).toBe('pass')
  })

  it('does not ask for a break before the first play', () => {
    expect(status('ads.break-before-resume', [run(playing())])).toBe('not-checked')
  })

  it('accepts a rewarded break as the break before resuming', () => {
    expect(status('ads.break-before-resume', [run([...playing(), sdk(3000, 'gameplayStop'), ...adBreak(3600, 'rewarded'), sdk(5200, 'gameplayStart')])])).toBe('pass')
  })

  it('fails a declared break point that never asks for a break', () => {
    expect(status('ads.break-before-resume', [run([...playing(), sdk(3000, 'gameplayStop')], { expect: 'commercialBreak', scenario: 'replay' })])).toBe('fail')
  })

  it('asks for a look, not a verdict, when the scenario could not be finished', () => {
    const steps = [{ step: { waitFor: '#result' }, ok: false, problem: '#result never showed up' }]
    expect(status('ads.break-before-resume', [run(playing(), { expect: 'commercialBreak', scenario: 'replay', steps })])).toBe('review')
  })

  it('fails a break asked for while play is still reported as running', () => {
    expect(status('ads.stop-before-break', [run([...playing(), ...adBreak(3000, 'commercial')])])).toBe('fail')
    expect(status('ads.stop-before-break', [run(pauseBreakResume)])).toBe('pass')
  })

  it('allows a break from a menu, where play was never started', () => {
    expect(status('ads.stop-before-break', [run([...loaded(), ...adBreak(1500, 'rewarded')])])).toBe('pass')
  })

  it('fails gameplay events while a break is running', () => {
    expect(status('ads.no-events-during-break', [run([...playing(), sdk(3000, 'gameplayStop'), ...adBreak(3600, 'commercial'), sdk(4000, 'gameplayStart')])])).toBe('fail')
    expect(status('ads.no-events-during-break', [run(pauseBreakResume)])).toBe('pass')
  })

  it('fails sound during an ad that played, with a grace for the fade', () => {
    const quiet = [...pauseBreakResume, audio(1100, 'on'), audio(3900, 'off'), audio(5300, 'on')]
    const loud = [...pauseBreakResume, audio(1100, 'on')]
    expect(status('ads.silent-during-break', [run(quiet)])).toBe('pass')
    expect(status('ads.silent-during-break', [run(loud)])).toBe('fail')
  })

  it('does not judge sound when the game made none, or no ad played', () => {
    expect(status('ads.silent-during-break', [run(pauseBreakResume)])).toBe('not-checked')
    expect(status('ads.silent-during-break', [run([...playing(), audio(1100, 'on'), sdk(3000, 'gameplayStop'), ...adBreak(3600, 'commercial', { outcome: 'no-fill' })])])).toBe('not-checked')
  })
})

describe('rewarded', () => {
  const offer = (extra: Partial<Offer> = {}): Offer => ({ adId: 1, selector: '#watch', text: 'Watch an ad', canvas: false, pictures: 1, videoIcon: true, colours: { coloured: 0.8, green: 0.02, dominant: 'blue' }, ...extra })
  const pressed = [...loaded(), ...adBreak(1500, 'rewarded')]

  it('fails a green button and passes a blue one', () => {
    expect(status('rewarded.not-green', [run(pressed, { offers: [offer({ colours: { coloured: 0.8, green: 0.9, dominant: 'green' } })] })])).toBe('fail')
    expect(status('rewarded.not-green', [run(pressed, { offers: [offer()] })])).toBe('pass')
  })

  it('does not call a button green for a little green on it', () => {
    expect(status('rewarded.not-green', [run(pressed, { offers: [offer({ colours: { coloured: 0.05, green: 1, dominant: 'green' } })] })])).toBe('pass')
    expect(status('rewarded.not-green', [run(pressed, { offers: [offer({ colours: { coloured: 0.8, green: 0.3, dominant: 'blue' } })] })])).toBe('pass')
  })

  it('asks for a look when the button is drawn on a canvas', () => {
    expect(status('rewarded.not-green', [run(pressed, { offers: [offer({ canvas: true, colours: { coloured: 0.8, green: 0.9, dominant: 'green' } })] })])).toBe('review')
    expect(status('rewarded.video-icon', [run(pressed, { offers: [offer({ canvas: true, videoIcon: false, pictures: 0 })] })])).toBe('review')
  })

  it('fails a button with no icon, and asks about one it cannot recognise', () => {
    expect(status('rewarded.video-icon', [run(pressed, { offers: [offer({ videoIcon: false, pictures: 0 })] })])).toBe('fail')
    expect(status('rewarded.video-icon', [run(pressed, { offers: [offer({ videoIcon: false, pictures: 2 })] })])).toBe('review')
    expect(status('rewarded.video-icon', [run(pressed, { offers: [offer()] })])).toBe('pass')
  })

  it('is not checked until a scenario presses a rewarded offer', () => {
    expect(status('rewarded.not-green', [run(loaded())])).toBe('not-checked')
    expect(status('rewarded.video-icon', [run(loaded())])).toBe('not-checked')
    expect(status('rewarded.no-fill-silent', [run(pressed)])).toBe('not-checked')
  })

  it('fails a message about there being no ad', () => {
    const after = (added: string[]) => ({ t: 2400, kind: 'screen' as const, name: 'text-after-no-reward', detail: { id: 1, added, offerStillShown: false } })
    const noFill = [...loaded(), ...adBreak(1500, 'rewarded', { outcome: 'no-fill' })]
    expect(findings('rewarded.no-fill-silent', [run([...noFill, after(['No ad available right now'])])])).toEqual(['After a rewarded ad with nothing to show, the game displayed: "No ad available right now".'])
    expect(status('rewarded.no-fill-silent', [run([...noFill, after(['Shop'])])])).toBe('review')
    expect(status('rewarded.no-fill-silent', [run([...noFill, after([])])])).toBe('pass')
  })
})

describe('screen', () => {
  it('fails a visible link to a file inside the package', () => {
    expect(status('links.into-package', [run([...loaded(), links(1200, { href: './privacy.html', resolved: `${ORIGIN}/games/preflight/build/privacy.html` })])])).toBe('fail')
    expect(status('links.into-package', [run([...loaded(), links(1200, { href: '#top', resolved: `${ORIGIN}/games/preflight/build/index.html#top` })])])).toBe('pass')
  })

  it('warns about a plain external link, unless it was opened through the SDK', () => {
    const outside = links(1200, { href: 'https://example.com/privacy', resolved: 'https://example.com/privacy' })
    expect(status('links.external-via-sdk', [run([...loaded(), outside])])).toBe('warn')
    expect(status('links.external-via-sdk', [run([...loaded(), outside, sdk(1500, 'openExternalLink', 'https://example.com/privacy')])])).toBe('pass')
    expect(status('links.into-package', [run([...loaded(), outside])])).toBe('pass')
  })

  it('warns about a button that animates endlessly while play is stopped', () => {
    expect(status('ui.still-buttons', [run([...loaded(), animations(1200, { name: 'pulse', control: '#shop' })])])).toBe('warn')
  })

  it('leaves alone animation during play, during loading, and off buttons', () => {
    expect(status('ui.still-buttons', [run([...playing(), animations(1500, { name: 'pulse', control: '#fire' }), animations(1900)])])).toBe('pass')
    expect(status('ui.still-buttons', [run([animations(300, { name: 'spin', control: '#skip' }), animations(800), ...loaded()])])).toBe('pass')
    expect(status('ui.still-buttons', [run([...loaded(), animations(1200, { name: 'bob', control: null })])])).toBe('pass')
  })

  it('counts an animation that began in play and is still going when play stops', () => {
    expect(status('ui.still-buttons', [run([...playing(), animations(1500, { name: 'pulse', control: '#again' }), sdk(3000, 'gameplayStop'), sdk(6000, 'note')])])).toBe('warn')
  })
})

describe('display', () => {
  const at = (width: number, height: number, scroll: [number, number], canvas?: [number, number]) => run(loaded(), {
    kind: 'viewport',
    viewport: 'desktop-small',
    layout: { viewport: { width, height }, scroll: { width: scroll[0], height: scroll[1] }, canvases: canvas !== undefined ? [{ x: 0, y: 0, width: canvas[0], height: canvas[1] }] : [] }
  })

  it('fails a page that scrolls in its frame', () => {
    expect(status('display.fits-frame', [at(640, 360, [640, 360], [640, 360])])).toBe('pass')
    expect(status('display.fits-frame', [at(640, 360, [1280, 720])])).toBe('fail')
  })

  it('warns when a canvas runs outside the frame without scrolling', () => {
    expect(status('display.fits-frame', [at(640, 360, [640, 360], [800, 450])])).toBe('warn')
  })
})

describe('package', () => {
  it('needs index.html at the root', () => {
    expect(status('package.index-html', [], build({ files: [{ path: 'game/index.html', bytes: 10 }] }))).toBe('fail')
    expect(status('package.index-html', [])).toBe('pass')
  })

  it('warns about development files', () => {
    expect(status('package.no-dev-files', [], build({ files: [{ path: 'index.html', bytes: 10 }, { path: 'assets/main.js.map', bytes: 10 }] }))).toBe('warn')
    expect(status('package.no-dev-files', [], build({ files: [{ path: 'index.html', bytes: 10 }, { path: 'assets/main.js', bytes: 10 }] }))).toBe('pass')
  })

  it('fails root-relative paths in HTML and CSS, and leaves protocol-relative ones', () => {
    expect(status('package.relative-urls', [], build({ text: { 'index.html': '<script src="/assets/main.js"></script>' } }))).toBe('fail')
    expect(status('package.relative-urls', [], build({ text: { 'style.css': 'body { background: url(/bg.png) }' } }))).toBe('fail')
    expect(status('package.relative-urls', [], build({ text: { 'index.html': '<script src="//cdn.example/x.js"></script><a href="./a.html">' } }))).toBe('pass')
  })

  it('warns over 8 MB in total or 5 MB before loading finishes', () => {
    const MB = 1024 * 1024
    expect(status('package.size', [], build({ totalBytes: 9 * MB }))).toBe('warn')
    const heavy = [{ t: 200, kind: 'request' as const, name: 'local', detail: { path: '/a', bytes: 6 * MB } }, ...loaded()]
    expect(status('package.size', [run(heavy, { kind: 'passive' })])).toBe('warn')
    const late = [...loaded(), { t: 2000, kind: 'request' as const, name: 'local', detail: { path: '/a', bytes: 6 * MB } }]
    expect(status('package.size', [run(late, { kind: 'passive' })])).toBe('pass')
  })

  it('fails requests to other hosts, once per host', () => {
    const fonts = [external(300, 'https://fonts.googleapis.com/css?family=A'), external(320, 'https://fonts.googleapis.com/css?family=B')]
    expect(findings('network.no-external-requests', [run([...loaded(), ...fonts])])).toEqual(['Request to another host: fonts.googleapis.com.'])
  })

  it('fails uncaught errors', () => {
    expect(status('runtime.no-errors', [run([...loaded(), error(1200, 'TypeError: x is undefined\n    at main.js:1')])])).toBe('fail')
    expect(status('runtime.no-errors', [run(loaded())])).toBe('pass')
  })

  it('fails a game that does not load, or throws, with storage blocked', () => {
    expect(status('storage.blocked-ok', [run([sdk(100, 'init'), error(150, 'SecurityError: The operation is insecure.')], { kind: 'storage-blocked', loaded: false })])).toBe('fail')
    expect(status('storage.blocked-ok', [run([...loaded(), error(950, 'SecurityError')], { kind: 'storage-blocked' })])).toBe('fail')
    expect(status('storage.blocked-ok', [run(loaded(), { kind: 'storage-blocked' })])).toBe('pass')
    expect(status('storage.blocked-ok', [run(loaded())])).toBe('not-checked')
  })
})
