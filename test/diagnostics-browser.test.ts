import { expect, it } from 'vitest'
import { profile } from '../src/diagnostics.js'

it('captures a delayed first-control marker and a deliberate main-thread stall', async () => {
  const report: any = await profile('startup', new URL('../fixtures/diagnostics', import.meta.url).pathname, { ready: [{ click: { selector: '#play' } }] }, { runs: 1, seconds: 1, cpu: 1, slow: false })
  const run = report.data.runs[0]
  expect(run.milestones.menu).toBeGreaterThanOrEqual(120)
  expect(run.milestones.playToControl).toBeGreaterThanOrEqual(250)
  expect(run.stats.longest).toBeGreaterThan(150)
  expect(run.phases.gameplay.count).toBeGreaterThan(0)
}, 45000)

it('applies network latency to real local resources and keeps warm marks fresh', async () => {
  const report: any = await profile('startup', new URL('../fixtures/diagnostics', import.meta.url).pathname, { ready: [{ click: { selector: '#play' } }] }, { runs: 1, seconds: 1, cpu: 1, slow: true, warm: false })
  const resource = report.data.runs[0].resources.find((r: any) => r.name.endsWith('payload.js'))
  expect(resource.duration).toBeGreaterThan(100)
  const warm: any = await profile('startup', new URL('../fixtures/diagnostics', import.meta.url).pathname, { ready: [{ click: { selector: '#play' } }] }, { runs: 1, seconds: 1, cpu: 1, slow: false, warm: true })
  expect(warm.data.runs[0].sdkEvents.filter((e: any) => e.name === 'gameLoadingFinished')).toHaveLength(1)
  expect(warm.data.runs[0].milestones.playToControl).toBeGreaterThan(250)
}, 45000)
