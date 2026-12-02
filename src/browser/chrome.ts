/**
 * One headless Chrome driven over the DevTools protocol, and the isolated tabs runs happen in. Each tab gets a
 * browser context of its own, so no two runs share saved state.
 *
 * No Playwright or Puppeteer: the install stays small and the tool uses whichever Chrome is already on the machine.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The DevTools protocol is untyped here on purpose: its messages are read where they are used.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
]

export function findChrome (): string | undefined {
  return CANDIDATES.find(path => path !== undefined && path !== '' && existsSync(path))
}

/** A tab's events, for the session that owns it. */
export type Listener = (method: string, params: Json, sessionId: string) => void

export class Browser {
  private id = 0
  private readonly waiting = new Map<number, { done: (value: Json) => void, fail: (error: Error) => void }>()
  private readonly listeners = new Map<string, Listener>()
  closed = false

  private constructor (
    private readonly chrome: ChildProcess,
    private readonly socket: WebSocket,
    private readonly profile: string
  ) {
    socket.onmessage = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data))
      const waiter = message.id !== undefined ? this.waiting.get(message.id) : undefined
      if (waiter !== undefined) {
        this.waiting.delete(message.id)
        if (message.error !== undefined) waiter.fail(new Error(String(message.error.message)))
        else waiter.done(message.result)
      } else if (message.method !== undefined && message.sessionId !== undefined) {
        this.route(message.sessionId)?.(message.method, message.params, message.sessionId)
      }
    }
    socket.onclose = () => {
      this.closed = true
      for (const waiter of this.waiting.values()) waiter.fail(new Error('Chrome went away'))
      this.waiting.clear()
    }
  }

  /** Child sessions (workers, frames) report to the tab that owns them. */
  private readonly parents = new Map<string, string>()
  private route (sessionId: string): Listener | undefined {
    return this.listeners.get(sessionId) ?? this.listeners.get(this.parents.get(sessionId) ?? '')
  }

  adopt (childSessionId: string, parentSessionId: string): void {
    this.parents.set(childSessionId, this.parents.get(parentSessionId) ?? parentSessionId)
  }

  static async launch (): Promise<Browser> {
    const path = findChrome()
    if (path === undefined) throw new Error('No Chrome found. Install Chrome or set CHROME_PATH.')
    const profile = mkdtempSync(join(tmpdir(), 'poki-preflight-chrome-'))
    const chrome = spawn(path, [
      '--headless=new', '--mute-audio', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
      '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
      // WebGL without a GPU, so the same run works on a laptop and in CI.
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
      // Every tab is drawn as if in front: a run's tab must never be throttled as a background one.
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
      'about:blank'
    ], { stdio: ['ignore', 'ignore', 'pipe'] })
    const endpoint = await new Promise<string>((resolve, reject) => {
      let text = ''
      const timer = setTimeout(() => reject(new Error('Chrome did not start')), 20000)
      chrome.stderr?.on('data', (data: Buffer) => {
        text += String(data)
        const match = text.match(/DevTools listening on (ws:\/\/\S+)/)
        if (match?.[1] !== undefined) { clearTimeout(timer); resolve(match[1]) }
      })
      chrome.on('exit', () => { clearTimeout(timer); reject(new Error('Chrome exited as it started')) })
    })
    const socket = new WebSocket(endpoint)
    await new Promise((resolve, reject) => {
      socket.onopen = resolve
      socket.onerror = () => reject(new Error('No DevTools connection'))
    })
    return new Browser(chrome, socket, profile)
  }

  /** A DevTools call, given up after `ms`: one that does not answer has hung. */
  async send (method: string, params: Json = {}, sessionId?: string, ms = 45000): Promise<Json> {
    if (this.closed) throw new Error('Chrome went away')
    return await new Promise((resolve, reject) => {
      const id = ++this.id
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error(`${method} did not answer in ${ms / 1000} s`))
      }, ms)
      this.waiting.set(id, {
        done: value => { clearTimeout(timer); resolve(value) },
        fail: error => { clearTimeout(timer); reject(error) }
      })
      this.socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  }

  /** A new tab in a browser context of its own (its own storage), with its events sent to `listen`. */
  async tab (listen: Listener): Promise<Tab> {
    const { browserContextId } = await this.send('Target.createBrowserContext', { disposeOnDetach: false })
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId })
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true })
    this.listeners.set(sessionId, listen)
    return new Tab(this, browserContextId, targetId, sessionId)
  }

  async closeTab (tab: Tab): Promise<void> {
    this.listeners.delete(tab.sessionId)
    await this.send('Target.closeTarget', { targetId: tab.targetId }, undefined, 10000).catch(() => {})
    await this.send('Target.disposeBrowserContext', { browserContextId: tab.contextId }, undefined, 10000).catch(() => {})
  }

  async close (): Promise<void> {
    try { await this.send('Browser.close', {}, undefined, 5000) } catch { /* already gone */ }
    try { this.socket.close() } catch { /* already gone */ }
    if (this.chrome.exitCode === null) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { this.chrome.kill('SIGKILL'); resolve() }, 2000)
        this.chrome.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
    try { rmSync(this.profile, { recursive: true, force: true }) } catch { /* Chrome may still be flushing */ }
  }

  /** At once, however the run ends (a signal, an uncaught error). */
  kill (): void {
    try { this.chrome.kill('SIGKILL') } catch { /* already gone */ }
    try { rmSync(this.profile, { recursive: true, force: true }) } catch { /* already gone */ }
  }
}

export class Tab {
  constructor (
    readonly browser: Browser,
    readonly contextId: string,
    readonly targetId: string,
    readonly sessionId: string
  ) {}

  async send (method: string, params?: Json, ms?: number): Promise<Json> {
    return await this.browser.send(method, params, this.sessionId, ms)
  }
}
