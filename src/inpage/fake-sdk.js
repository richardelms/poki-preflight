/*
 * A stand-in for the Poki SDK, served in place of https://game-cdn.poki.com/scripts/v2/poki-sdk.js.
 *
 * It has the real SDK's shape (the method names and what each returns, read from the live loader and core) and
 * none of its network: no ads are fetched, nothing is sent anywhere. Every call is recorded, and what an ad break
 * does is scripted by the run: it plays, there is none to show, it fails, or it never ends.
 *
 * Plain JavaScript on purpose: it is served as text, so it must stand alone.
 */
(() => {
  const pp = window.__pp || (window.__pp = { events: [], emit (event) { event.t = performance.timeOrigin + performance.now(); this.events.push(event) } })
  const config = window.__ppConfig || {}
  const ads = Object.assign({ commercial: 'fill', rewarded: 'fill', init: 'ok', adMs: 1500 }, config.ads)
  pp.setAds = (next) => Object.assign(ads, next)
  pp.ads = ads

  const param = (name) => {
    const match = RegExp(`[?&]${name}=([^&]*)`).exec(location.search)
    return match && decodeURIComponent(match[1].replace(/\+/g, ' '))
  }

  /** Arguments as they can be written down: a callback is noted, not kept. */
  const plain = (args) => args.map(arg => {
    if (typeof arg === 'function') return '[function]'
    if (arg instanceof Element) return '[element]'
    try { return JSON.parse(JSON.stringify(arg ?? null)) } catch { return String(arg) }
  })
  const called = (name, args) => pp.emit({ kind: 'sdk', name, detail: { args: plain(args) } })

  // ---------------------------------------------------------------- init

  let ready = null
  const init = (...args) => {
    called('init', args)
    if (ready) return ready
    ready = new Promise((resolve, reject) => {
      if (ads.init === 'hang') return
      // The real SDK takes a moment (its core script loads); a game must not assume init is instant.
      setTimeout(() => ads.init === 'reject' ? reject(new Error('poki-preflight: scripted init failure')) : resolve(), 30)
    })
    return ready
  }
  /** As the real loader does: once init has been asked for, what follows waits for it to settle. */
  const settled = () => ready ? ready.then(() => {}, () => {}) : Promise.resolve()

  // ---------------------------------------------------------------- ad breaks

  let count = 0
  const runBreak = (type, arg) => {
    const onStart = typeof arg === 'function' ? arg : arg && typeof arg.onStart === 'function' ? arg.onStart : null
    const outcome = ads[type]
    const id = ++count
    const overlapping = pp.inBreak !== null
    // What the player pressed to ask for it, for the rules about how a rewarded offer looks.
    const pressed = pp.lastPointer
    const trigger = pressed ? { ageMs: Math.round(performance.timeOrigin + performance.now() - pressed.at), x: pressed.x, y: pressed.y, element: pressed.element } : null
    pp.emit({ kind: 'ad', name: 'requested', detail: { id, type, outcome, overlapping, trigger } })
    return settled().then(() => new Promise((resolve, reject) => {
      pp.inBreak = type
      const finish = (result, failed) => {
        pp.inBreak = null
        pp.emit({ kind: 'ad', name: 'finished', detail: { id, type, outcome, result: failed ? 'rejected' : result ?? null } })
        // No reward was given: once the game has settled, note any words that were not on screen before the press.
        if (type === 'rewarded' && result !== true && pressed && pp.visibleText) {
          const numberless = (text) => text.replace(/\d+/g, '#')
          const before = new Set((pressed.text || []).map(numberless))
          setTimeout(() => {
            const added = pp.visibleText().filter(text => !before.has(numberless(text)))
            pp.emit({ kind: 'screen', name: 'text-after-no-reward', detail: { id, added, offerStillShown: !!(pressed.node && pp.visible(pressed.node)) } })
          }, 700)
        }
        if (failed) reject(new Error('poki-preflight: scripted ad failure'))
        else resolve(result)
      }
      if (outcome === 'hang') return
      if (outcome === 'no-fill') { setTimeout(() => finish(type === 'rewarded' ? false : undefined), 100); return }
      if (outcome === 'reject') { setTimeout(() => finish(undefined, true), 100); return }
      setTimeout(() => {
        pp.emit({ kind: 'ad', name: 'started', detail: { id, type } })
        try { if (onStart) onStart() } catch (error) { pp.emit({ kind: 'error', name: 'onStart threw', detail: { message: String(error) } }) }
        setTimeout(() => finish(type === 'rewarded' ? true : undefined), outcome === 'slow' ? 8000 : ads.adMs)
      }, 50)
    }))
  }

  // ---------------------------------------------------------------- measure

  /** The real loader's own checks, word for word in effect: a bad call is logged and dropped. */
  const measureProblem = (category, what, action) => {
    if (category === '' || what === '') return 'first two arguments (category and what) are required'
    if ([category, what, action].some(value => /[^A-Za-z0-9_: .+|-]/.test(value))) return 'arguments may only contain A-Z, a-z, 0-9, spaces, "-", "_", ":", ".", "+", and "|"'
    if ([category, what, action].join(' ').split(/\d+|\{n\}/i).length - 1 > 2) return 'at most 2 numeric values across category, what, and action combined'
    return null
  }
  const measure = (category, what, action, data) => {
    category = `${category}`.trim()
    what = what === undefined ? '' : `${what}`.trim()
    action = action === undefined ? '' : `${action}`.trim()
    const problem = measureProblem(category, what, action)
    pp.emit({ kind: 'sdk', name: 'measure', detail: { args: plain(data === undefined ? [category, what, action] : [category, what, action, data]), ...(problem ? { rejected: problem } : {}) } })
    if (!problem) window.dispatchEvent(new CustomEvent('pokiMeasure', { detail: { category, action: what, label: action, data } }))
  }

  // ---------------------------------------------------------------- the object

  const recorded = (name, result) => (...args) => { called(name, args); return typeof result === 'function' ? result(...args) : result }
  const sdk = {
    init,
    initWithVideoHB: init,
    commercialBreak: (...args) => { called('commercialBreak', args); return runBreak('commercial', args[0]) },
    rewardedBreak: (...args) => { called('rewardedBreak', args); return runBreak('rewarded', args[0]) },
    measure,
    displayAd: recorded('displayAd', (container, size, onCanDestroy, onRendered) => { if (onRendered) onRendered(true); if (onCanDestroy) onCanDestroy() }),
    destroyAd: recorded('destroyAd'),
    getLeaderboard: recorded('getLeaderboard', () => Promise.resolve()),
    shareableURL: recorded('shareableURL', (params = {}) => {
      const query = Object.entries(params).map(([key, value]) => `gd${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')
      return Promise.resolve(`https://poki.com/en/g/preflight${query ? `?${query}` : ''}`)
    }),
    getURLParam: (name) => param(`gd${name}`) || param(name) || '',
    getLanguage: () => (param('iso_lang') || navigator.language.toLowerCase()).split('-')[0],
    getDeviceInfo: () => ({ category: navigator.maxTouchPoints > 0 && /mobile/i.test(navigator.userAgent) ? 'mobile' : 'desktop' }),
    isAdBlocked: () => false,
    getUser: recorded('getUser', () => settled().then(() => null)),
    getToken: recorded('getToken', () => settled().then(() => null)),
    login: recorded('login', () => settled().then(() => { throw new Error('poki-preflight: no accounts in a local run') })),
    generateScreenshot: recorded('generateScreenshot', () => settled().then(() => ''))
  }
  for (const name of [
    'captureError', 'customEvent', 'gameInteractive', 'gameLoadingFinished', 'gameLoadingProgress', 'gameLoadingStart',
    'gameplayStart', 'gameplayStop', 'happyTime', 'logError', 'muteAd', 'roundEnd', 'roundStart', 'sendHighscore',
    'setDebug', 'setDebugTouchOverlayController', 'setLogging', 'setPlayerAge', 'setPlaytestCanvas',
    'enableEventTracking', 'openExternalLink', 'updateGameAndReload', 'playtestSetCanvas', 'playtestCaptureHtmlOnce',
    'playtestCaptureHtmlForce', 'playtestCaptureHtmlOn', 'playtestCaptureHtmlOff', 'movePill', 'showLeaderboard'
  ]) sdk[name] = recorded(name)

  window.PokiSDK = sdk
  pp.emit({ kind: 'note', name: 'sdk-loaded', detail: {} })
})()
