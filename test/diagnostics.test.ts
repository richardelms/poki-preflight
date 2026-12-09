import { integrateOccupancy } from '../src/crown-load.js'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { economics, frameStats } from '../src/diagnostics.js'
describe('diagnostics', () => {
  it('distinguishes equal averages with different tail latency', () => {
    const steady = frameStats(Array(50).fill(20))
    const hitch = frameStats([...Array(49).fill(16), 216])
    expect(steady.averageFps).toBe(hitch.averageFps)
    expect(steady.p99).toBe(20)
    expect(hitch.p99).toBe(216)
    expect(hitch.over50).toBe(1)
    expect(frameStats([]).p99).toBeNull()
  })
  it('accounts for idle servers and undefined cost per player', () => {
    const input = { players: 0, capacity: 50, serverHourly: 1, gbHourly: 0, pricePerGB: 1, fixedMonthly: 730 }
    expect(economics(input)).toMatchObject({ servers: 1, totalHourly: 2, perPlayerHour: null })
    expect(economics({ ...input, players: 51, gbHourly: 3 })).toMatchObject({ servers: 2, totalHourly: 6, perPlayerHour: 6 / 51 })
    expect(() => economics({ ...input, capacity: 0 })).toThrow()
    expect(() => economics({ ...input, gbHourly: NaN })).toThrow()
  })
})

it('resets the frame clock across hidden intervals and bounds samples', () => {
  let tickFrame: (t: number) => void = () => {}
  let visibility: () => void = () => {}
  const document = { hidden: false, addEventListener: (_: string, fn: () => void) => { visibility = fn } }
  const window: Record<string, any> = {}
  const performance = { mark: () => {}, now: () => 0 }
  runInNewContext(readFileSync(new URL('../src/inpage/diagnostics.js', import.meta.url), 'utf8'), {
    window, document, performance, requestAnimationFrame: (fn: (t: number) => void) => { tickFrame = fn }, PerformanceObserver: { supportedEntryTypes: [] }
  })
  tickFrame(0); tickFrame(20)
  document.hidden = true; visibility(); tickFrame(1000)
  document.hidden = false; visibility(); tickFrame(2000); tickFrame(2020)
  expect(window.__pfDiagnostics.frames.map((f: { ms: number }) => f.ms)).toEqual([20, 20])
  for (let n = 0; n < 50100; n++) tickFrame(2040 + n * 20)
  expect(window.__pfDiagnostics.frames).toHaveLength(50000)
  expect(window.__pfDiagnostics.truncated).toBe(true)
})

it('integrates observed players and excludes missing health intervals', () => {
  expect(integrateOccupancy([{ at: 0, players: 2, cpu: 10 }, { at: 1000, players: 4, cpu: 20 }, { at: 10000, players: 20, cpu: 90 }])).toEqual({ playerHours: 3 / 3600, observedSeconds: 1, averagePlayers: 3, cpuCorePercent: 15 })
})
