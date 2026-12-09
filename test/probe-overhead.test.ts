import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { Browser } from '../src/browser/chrome.js'
import { Session, sleep } from '../src/browser/session.js'
import { serveBuild } from '../src/serve.js'

it('records paired diagnostic overhead observations without imposing a noise-sensitive threshold', async () => {
  const server = await serveBuild(new URL('../fixtures/diagnostics', import.meta.url).pathname)
  const browser = await Browser.launch()
  const pairs = []
  try {
    for (let pair = 0; pair < 3; pair++) {
      const measurements: Record<string, number> = {}
      for (const enabled of (pair % 2 ? [true, false] : [false, true])) {
        const session = await Session.open(browser, server)
        try {
          if (enabled) await session.diagnostics('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(new URL('../src/inpage/diagnostics.js', import.meta.url), 'utf8') })
          await session.diagnostics('Performance.enable')
          await session.navigate()
          expect(await session.waitForSdk('gameLoadingFinished')).not.toBeNull()
          const task = async (): Promise<number> => (await session.diagnostics('Performance.getMetrics')).metrics.find((m: any) => m.name === 'TaskDuration').value
          const start = await task()
          await sleep(2000)
          measurements[enabled ? 'probeTaskMs' : 'baselineTaskMs'] = (await task() - start) * 1000
        } finally { await session.close() }
      }
      pairs.push(measurements)
    }
    mkdirSync('.poki-preflight/part2', { recursive: true })
    writeFileSync('.poki-preflight/part2/probe-overhead.json', JSON.stringify({ measuredAt: new Date().toISOString(), conditions: 'Three alternating-order baseline/probe pairs, 2 seconds after menu, idle fixture, headless Chrome. Existing QA instrumentation in both arms. Not a game workload or statistical overhead guarantee.', pairs }, null, 2))
  } finally { await browser.close(); await server.close() }
}, 45000)
