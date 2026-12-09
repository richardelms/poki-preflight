import { arch, cpus, platform } from 'node:os'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { Browser } from './browser/chrome.js'
import { Session, sleep } from './browser/session.js'
import { openBuild } from './package/open.js'
import { serveBuild } from './serve.js'
import { runSteps } from './scenario.js'
import type { Config } from './config.js'

export function frameStats (values: number[]): Record<string, number | null> {
  const sorted = values.filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b)
  const n = sorted.length
  const percentile = (p: number): number | null => sorted[Math.max(0, Math.ceil(n * p) - 1)] ?? null
  return { count: n, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), longest: sorted[n - 1] ?? null, over33: sorted.filter(v => v > 33.333).length, over50: sorted.filter(v => v > 50).length, averageFps: n ? 1000 * n / sorted.reduce((a, b) => a + b, 0) : null }
}
export function economics (input: Record<string, number>): Record<string, number | null> {
  for (const key of ['players', 'capacity', 'serverHourly', 'gbHourly', 'pricePerGB', 'fixedMonthly']) {
    if (!Number.isFinite(input[key]) || input[key]! < 0) throw new Error(`Invalid ${key}`)
  }
  if (input.capacity! < 1) throw new Error('capacity must be at least one player')
  const servers = Math.max(1, Math.ceil(input.players! / input.capacity!))
  const compute = servers * input.serverHourly!
  const bandwidth = input.gbHourly! * input.pricePerGB!
  const fixed = input.fixedMonthly! / 730
  return { servers, compute, bandwidth, fixed, totalHourly: compute + bandwidth + fixed, perPlayerHour: input.players! ? (compute + bandwidth + fixed) / input.players! : null }
}
export function envelope (tool: string, data: unknown, meta: unknown = {}): unknown {
  return { schemaVersion: 1, tool, createdAt: new Date().toISOString(), meta, data }
}
function fingerprint (dir: string): string {
  const hash = createHash('sha256')
  function walk (path: string, prefix: string): void {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix + entry.name
      if (entry.isDirectory()) walk(join(path, entry.name), relative + '/')
      else if (entry.isFile()) { hash.update(relative + '\0'); hash.update(readFileSync(join(path, entry.name))) }
    }
  }
  walk(dir, '')
  return hash.digest('hex')
}
export async function profile (tool: string, source: string, config: Config, options: { runs: number, seconds: number, cpu: number, slow: boolean, warm?: boolean, scenario?: string }): Promise<unknown> {
  const build = openBuild(source)
  const server = await serveBuild(build.dir, () => {}, options.warm).catch(error => { build.close(); throw error })
  let browser: Browser | undefined
  try {
    browser = await Browser.launch()
    const browserVersion = await browser.send('Browser.getVersion')
    const runs = []
    const scenario = options.scenario === undefined ? undefined : config.scenarios?.find(s => s.name === options.scenario)
    if (options.scenario !== undefined && scenario === undefined) throw new Error('Unknown scenario')
    for (let i = 0; i < options.runs; i++) {
      const session = await Session.open(browser, server, { seed: config.seed })
      try {
        await session.diagnostics('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(new URL('./inpage/diagnostics.js', import.meta.url), 'utf8') })
        await session.diagnostics('Network.enable')
        await session.diagnostics('Emulation.setCPUThrottlingRate', { rate: options.cpu })
        if (options.slow) await session.diagnostics('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 100000 })
        if (options.warm) {
          await session.diagnostics('Network.setCacheDisabled', { cacheDisabled: false })
          await session.navigate()
          if (await session.waitForSdk('gameLoadingFinished', config.loadTimeoutMs ?? 30000) === null) throw new Error('Cache priming did not finish')
          session.timeline.events.length = 0
        }
        await session.navigate()
        const loaded = await session.waitForSdk('gameLoadingFinished', config.loadTimeoutMs ?? 30000)
        if (loaded === null) throw new Error('Loading did not finish')
        const steps = await runSteps(session, [...(scenario?.from === 'menu' ? [] : config.ready ?? []), ...(scenario?.steps ?? [])])
        if (steps.some(s => !s.ok)) throw new Error('A scenario step failed: ' + JSON.stringify(steps))
        await sleep(options.seconds * 1000)
        const capture = await session.js('({ ...window.__pfDiagnostics, sdkEvents: window.__pp.events.filter(e => e.kind === \'sdk\' || e.kind === \'ad\').map(e => ({...e, t:e.t-performance.timeOrigin})), marks: performance.getEntriesByType(\'mark\').map(e => ({name:e.name, at:e.startTime})), resources: performance.getEntriesByType(\'resource\').map(e => ({name:new URL(e.name).pathname, at:e.startTime, duration:e.duration, transferBytes:e.transferSize, decodedBytes:e.decodedBodySize})), navigation: performance.getEntriesByType(\'navigation\')[0]?.toJSON() })')
        const events = capture.sdkEvents as Array<{ t: number, kind: string, name: string }>
        const phases: Record<string, number[]> = { loading: [], menu: [], gameplay: [], ad: [] }
        for (const frame of capture.frames) {
          let state = 'loading'
          for (const e of events) {
            if (e.t > frame.at) break
            if (e.kind === 'ad' && e.name === 'started') state = 'ad'
            else if (e.kind === 'ad' && e.name === 'finished') state = 'menu'
            else if (e.kind === 'sdk' && e.name === 'gameplayStart') state = 'gameplay'
            else if (e.kind === 'sdk' && ['gameplayStop', 'gameLoadingFinished'].includes(e.name)) state = 'menu'
          }
          if (!events.some(e => e.t > frame.at - frame.ms && e.t < frame.at)) phases[state]!.push(frame.ms)
        }
        const mark = (name: string): number | null => capture.marks.find((m: { name: string }) => m.name === 'preflight:' + name || m.name === 'crown:' + name)?.at ?? null
        const menu = mark('menu'); const play = mark('play'); const playing = mark('playing')
        runs.push({ ...capture, sdkEvents: events, phases: Object.fromEntries(Object.entries(phases).map(([name, values]) => [name, frameStats(values)])), stats: frameStats(capture.frames.map((f: { ms: number }) => f.ms)), milestones: { menu, play, playing, playToControl: play !== null && playing !== null && playing >= play ? playing - play : null } })
      } finally { await session.close() }
    }
    return envelope(tool, { runs }, { buildSha256: fingerprint(build.dir), browser: browserVersion.product, host: { platform: platform(), arch: arch(), cpu: cpus()[0]?.model ?? 'unknown' }, viewport: '1031x580', cache: options.warm ? 'warm reload after loading-finished; HTTP cache enabled' : 'cold; server no-store', cpu: options.cpu, network: options.slow ? '1.6Mbps / 150ms' : 'unthrottled loopback', renderer: 'headless Chrome / SwiftShader; not a physical phone', sdk: 'local stand-in', scenario: options.scenario ?? 'ready then idle', limitations: 'Frame intervals are scheduling proxies, not presented GPU frames. Zero resource transfer size is not proof of zero bytes. Marks require game instrumentation. Cold means HTTP cache disabled; runs share a browser process and may benefit from warmed shader/JIT caches.' })
  } finally { await browser?.close(); await server.close(); build.close() }
}
