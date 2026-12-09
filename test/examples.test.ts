/** Opt-in acceptance captures; never touches hosting or the source game. */
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import { profile } from '../src/diagnostics.js'

const source = process.env.CROWN_BUILD ?? new URL('../../../crownCity/artifacts/poki/crown-city-poki-1.0.7-single-player-9ae03c2a8d91.zip', import.meta.url).pathname
it.skipIf(!existsSync(source))('captures the released Crown City build with explicit provenance', async () => {
  expect(existsSync(source!)).toBe(true)
  const config = { seed: { 'single-player-started': '1', taught: '1' }, ready: [{ click: { selector: '#play' } }, { waitForSdk: 'gameplayStart' }] }
  mkdirSync('.poki-preflight/part2', { recursive: true })
  for (const tool of ['startup', 'performance']) {
    const report: any = await profile(tool, source!, config, { runs: 3, seconds: 5, cpu: 4, slow: tool === 'startup' })
    report.meta.source = 'Crown City 1.0.7 archived release ZIP; measured locally on 9 December 2026'
    expect(report.data.runs).toHaveLength(3)
    expect(report.data.runs.every((r: any) => r.frames.length > 10)).toBe(true)
    writeFileSync(`.poki-preflight/part2/${tool}.json`, JSON.stringify(report, null, 2))
  }
}, 240000)
