/**
 * One run of a build in one tab: the fake SDK served in place of the real one, the probe in the page, everything
 * else off the network, and all of it gathered into a timeline.
 */
import { readFileSync } from 'node:fs'
import type { Browser, Json, Tab } from './chrome.js'
import type { BuildServer } from '../serve.js'
import { Timeline, type AdOutcome, type TimelineEvent } from '../timeline.js'

const PROBE = readFileSync(new URL('../inpage/probe.js', import.meta.url), 'utf8')
const FAKE_SDK = readFileSync(new URL('../inpage/fake-sdk.js', import.meta.url), 'utf8')

/** Poki's own hosts for the SDK: the loader, its core, and the core's chunks. */
const SDK_HOST = /^https?:\/\/game-cdn\.poki\.com\//
const SDK_LOADER = /poki-sdk\.js(\?|$)/

export interface Viewport {
  name: string
  width: number
  height: number
  mobile: boolean
}

/** The three sizes Poki frames a desktop game at, and a phone both ways up. */
export const VIEWPORTS: Record<string, Viewport> = {
  'desktop-large': { name: 'desktop-large', width: 1031, height: 580, mobile: false },
  'desktop-medium': { name: 'desktop-medium', width: 836, height: 470, mobile: false },
  'desktop-small': { name: 'desktop-small', width: 640, height: 360, mobile: false },
  'phone-portrait': { name: 'phone-portrait', width: 390, height: 844, mobile: true },
  'phone-landscape': { name: 'phone-landscape', width: 844, height: 390, mobile: true }
}

export interface AdPlan {
  commercial?: AdOutcome
  rewarded?: AdOutcome
  init?: 'ok' | 'reject' | 'hang'
  /** How long a break that plays lasts. */
  adMs?: number
}

export interface SessionOptions {
  viewport?: Viewport
  ads?: AdPlan
  /** Saved values the page starts with (localStorage), unless it has its own. */
  seed?: Record<string, string>
  /** Make localStorage and sessionStorage throw, as a browser with site data blocked does. */
  blockStorage?: boolean
}

export interface Rect { x: number, y: number, left: number, top: number, width: number, height: number }

/** Where to press: an element, or a point as a fraction of the frame (for games drawn on a canvas). */
export type Target = { selector: string } | { x: number, y: number }

/** A screenshot taken just before a press, kept so the thing pressed can be shown as it looked. */
export interface Shot {
  at: number
  png: Buffer
  x: number
  y: number
  /** What the page says was under the press: the control's selector, text and box. */
  element: Json
}

const KEYS: Record<string, [key: string, code: number]> = {
  Space: [' ', 32],
  Enter: ['Enter', 13],
  Escape: ['Escape', 27],
  Tab: ['Tab', 9],
  Backspace: ['Backspace', 8],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowUp: ['ArrowUp', 38],
  ArrowRight: ['ArrowRight', 39],
  ArrowDown: ['ArrowDown', 40],
  ShiftLeft: ['Shift', 16],
  ControlLeft: ['Control', 17]
}

function keyOf (code: string): [key: string, code: number] {
  const known = KEYS[code]
  if (known !== undefined) return known
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter?.[1] !== undefined) return [letter[1].toLowerCase(), letter[1].charCodeAt(0)]
  const digit = /^Digit([0-9])$/.exec(code)
  if (digit?.[1] !== undefined) return [digit[1], digit[1].charCodeAt(0)]
  throw new Error(`Unknown key "${code}". Use a KeyboardEvent.code such as Space, Escape, ArrowLeft, KeyW or Digit1.`)
}

export class Session {
  readonly timeline = new Timeline()
  readonly shots: Shot[] = []
  /** Arrival position in the timeline that `waitForSdk` looks from: just after the last press, or the last match. */
  private cursor = 0
  private opened = 0
  private closed = false

  private constructor (
    private readonly browser: Browser,
    private readonly tab: Tab,
    private readonly server: BuildServer,
    readonly viewport: Viewport
  ) {}

  static async open (browser: Browser, server: BuildServer, options: SessionOptions = {}): Promise<Session> {
    const viewport = options.viewport ?? VIEWPORTS['desktop-large'] as Viewport
    const holder: { session?: Session } = {}
    const tab = await browser.tab((method, params, sessionId) => { holder.session?.heard(method, params, sessionId) })
    const session = holder.session = new Session(browser, tab, server, viewport)
    await session.prepare(options)
    return session
  }

  private async prepare (options: SessionOptions): Promise<void> {
    const { tab, viewport } = this
    await tab.send('Page.enable')
    await tab.send('Runtime.enable')
    await tab.send('Log.enable')
    // Workers and frames are attached too, so their requests are routed like the page's.
    await tab.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
    await tab.send('Runtime.addBinding', { name: '__ppEmit' })
    await tab.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
    await tab.send('Network.setCacheDisabled', { cacheDisabled: true }).catch(() => {})
    await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await tab.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.mobile ? 2 : 1,
      mobile: viewport.mobile,
      ...(viewport.mobile ? { screenOrientation: viewport.width > viewport.height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } } : {})
    })
    await tab.send('Emulation.setTouchEmulationEnabled', viewport.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false })
    if (viewport.mobile) {
      await tab.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' })
    }
    const config = { ads: options.ads ?? {}, seed: options.seed ?? null, blockStorage: options.blockStorage === true }
    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__ppConfig = ${JSON.stringify(config)};\n${PROBE}` })
  }

  /** Bytes of the build sent to this run's page, reported by the run's own server. */
  served (path: string, bytes: number, at: number): void {
    if (this.opened !== 0) this.note({ kind: 'request', name: 'local', detail: { path, bytes } }, at)
  }

  /** Opens the build. Poki passes a game its context in the query string, so one is given here too. */
  async navigate (): Promise<void> {
    this.cursor = 0
    this.timeline.events.length = 0
    this.opened = Date.now()
    await this.tab.send('Page.navigate', { url: `${this.server.url}?game_id=preflight&tag=preflight` })
  }

  // ---------------------------------------------------------------- what the browser reports

  private stamp (epochMs: number): number {
    return Math.round((epochMs - this.opened) * 10) / 10
  }

  note (event: Omit<TimelineEvent, 't'>, at = Date.now()): void {
    this.timeline.add({ t: this.stamp(at), ...event })
  }

  private heard (method: string, params: Json, sessionId: string): void {
    if (this.closed) return
    if (method === 'Runtime.bindingCalled' && params.name === '__ppEmit') {
      try {
        const event = JSON.parse(params.payload)
        this.timeline.add({ ...event, t: this.stamp(event.t) })
      } catch { /* not ours */ }
    } else if (method === 'Fetch.requestPaused') {
      this.route(params, sessionId).catch(() => {})
    } else if (method === 'Target.attachedToTarget') {
      this.browser.adopt(params.sessionId, sessionId)
      this.browser.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }, params.sessionId).catch(() => {})
      this.browser.send('Runtime.runIfWaitingForDebugger', {}, params.sessionId).catch(() => {})
    } else if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails
      this.note({ kind: 'error', name: 'uncaught', detail: { message: String(details.exception?.description ?? details.text).slice(0, 600) } })
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      const message = params.args.map((arg: Json) => String(arg.value ?? arg.description ?? '')).join(' ')
      this.note({ kind: 'error', name: 'console.error', detail: { message: message.slice(0, 600) } })
    } else if (method === 'Log.entryAdded' && params.entry.level === 'error') {
      // A blocked external request is already in the timeline as a request.
      if (/ERR_BLOCKED_BY_CLIENT/.test(params.entry.text)) return
      // The browser asks for a favicon by itself; a game without one has done nothing wrong.
      if (/favicon\.ico$/.test(String(params.entry.url ?? ''))) return
      this.note({ kind: 'error', name: 'log', detail: { message: `${String(params.entry.text)} ${String(params.entry.url ?? '')}`.trim().slice(0, 600) } })
    }
  }

  /** Every request the page makes stops here: the SDK is faked, the build is served, the rest is refused. */
  private async route (params: Json, sessionId: string): Promise<void> {
    const url: string = params.request.url
    const send = async (method: string, extra: Json = {}): Promise<void> => {
      await this.browser.send(method, { requestId: params.requestId, ...extra }, sessionId).catch(() => {})
    }
    if (SDK_HOST.test(url)) {
      const loader = SDK_LOADER.test(url)
      this.note({ kind: 'request', name: 'sdk', detail: { url, served: loader ? 'fake SDK' : 'empty script' } })
      await send('Fetch.fulfillRequest', {
        responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'text/javascript' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
          { name: 'Cache-Control', value: 'no-store' }
        ],
        body: Buffer.from(loader ? FAKE_SDK : '/* poki-preflight: the fake SDK needs no further scripts */').toString('base64')
      })
    } else if (url.startsWith(this.server.origin + '/') || !/^https?:/.test(url)) {
      await send('Fetch.continueRequest')
    } else {
      // Poki blocks requests to other hosts unless they are allowed for the game; so does a run.
      this.note({ kind: 'request', name: 'external', detail: { url, type: String(params.resourceType ?? '').toLowerCase() } })
      await send('Fetch.failRequest', { errorReason: 'BlockedByClient' })
    }
  }

  /** Configure diagnostics before navigation without exposing the underlying tab. */
  async diagnostics (method: string, params: Json = {}): Promise<Json> {
    return await this.tab.send(method, params)
  }

  // ---------------------------------------------------------------- reading the page

  /** Evaluates an expression in the page and gives its value. */
  async js (expression: string): Promise<Json> {
    const { result, exceptionDetails } = await this.tab.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: false })
    if (exceptionDetails !== undefined) throw new Error(String(exceptionDetails.exception?.description ?? exceptionDetails.text))
    return result.value
  }

  /** Waits for an expression in the page to hold; its value, or false if it never did. */
  async until (expression: string, timeoutMs = 8000): Promise<Json> {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      try {
        const value = await this.js(`(() => { try { return (${expression}) } catch { return undefined } })()`)
        if (value !== undefined && value !== null && value !== false) return value
      } catch { /* a page between documents: try again */ }
      await sleep(40)
    }
    return false
  }

  /** Waits for the game to call an SDK method, counting from the last press (or the last call waited for). */
  async waitForSdk (name: string, timeoutMs = 10000): Promise<TimelineEvent | null> {
    const found = await this.timeline.next(this.cursor, event => event.kind === 'sdk' && event.name === name, timeoutMs)
    if (found === null) return null
    this.cursor = found.after
    return found.event
  }

  /** Waits for the fake SDK to finish the break in progress, if there is one. */
  async waitForBreakEnd (timeoutMs = 15000): Promise<void> {
    await this.until('window.__pp && window.__pp.inBreak === null', timeoutMs)
  }

  async rect (selector: string, timeoutMs = 8000): Promise<Rect | null> {
    const found = await this.until(`window.__pp && window.__pp.rectOf(${JSON.stringify(selector)})`, timeoutMs)
    return found === false ? null : found
  }

  async screenshot (clip?: { x: number, y: number, width: number, height: number }): Promise<Buffer> {
    const { data } = await this.tab.send('Page.captureScreenshot', { format: 'png', ...(clip !== undefined ? { clip: { ...clip, scale: 1 } } : {}) })
    return Buffer.from(data, 'base64')
  }

  // ---------------------------------------------------------------- real input

  private async point (target: Target, timeoutMs: number): Promise<{ x: number, y: number } | null> {
    if ('selector' in target) {
      const rect = await this.rect(target.selector, timeoutMs)
      return rect === null ? null : { x: rect.x, y: rect.y }
    }
    return { x: target.x * this.viewport.width, y: target.y * this.viewport.height }
  }

  /**
   * A real press: a mouse click, or a tap on a phone. Trusted, so it counts as the player's own input.
   * False if the element never showed up.
   */
  async press (target: Target, timeoutMs = 8000): Promise<boolean> {
    const point = await this.point(target, timeoutMs)
    if (point === null) return false
    const { x, y } = point
    const element = await this.js(`window.__pp ? window.__pp.describeAt(${x}, ${y}) : null`).catch(() => null)
    this.shots.push({ at: this.stamp(Date.now()), png: await this.screenshot(), x, y, element })
    if (this.shots.length > 12) this.shots.shift()
    this.cursor = this.timeline.events.length
    if (this.viewport.mobile) {
      await this.tab.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1, radiusX: 8, radiusY: 8, force: 1 }] })
      await sleep(40)
      await this.tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      await this.tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
      await this.tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
      await this.tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
    }
    return true
  }

  /** A real key press, named by its `KeyboardEvent.code`. */
  async key (code: string, holdMs = 30): Promise<void> {
    const [key, windowsVirtualKeyCode] = keyOf(code)
    this.cursor = this.timeline.events.length
    await this.tab.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key, windowsVirtualKeyCode })
    await sleep(holdMs)
    await this.tab.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key, windowsVirtualKeyCode })
  }

  // ---------------------------------------------------------------- the end

  async close (): Promise<void> {
    this.closed = true
    await this.browser.closeTab(this.tab)
  }
}

export const sleep = async (ms: number): Promise<void> => await new Promise(resolve => setTimeout(resolve, ms))
