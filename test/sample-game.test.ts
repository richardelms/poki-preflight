/**
 * Every rule against a real page in a real Chrome: the sample game as it is must pass, and each of its switches
 * must trip the one rule it breaks.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { findChrome } from '../src/browser/chrome.js'
import { validateConfig } from '../src/config.js'
import { judge, type Judgement } from '../src/findings.js'
import { openBuild } from '../src/package/open.js'
import { RULES } from '../src/rules/index.js'
import { gather } from '../src/runner.js'

const SAMPLE = new URL('../fixtures/sample-game/', import.meta.url).pathname
const config = validateConfig(JSON.parse(readFileSync(join(SAMPLE, 'poki-preflight.json'), 'utf8')))
const temporary: string[] = []
afterAll(() => { for (const dir of temporary) rmSync(dir, { recursive: true, force: true }) })

async function check (faults: string[], extraFiles: Record<string, string> = {}): Promise<Judgement> {
  const dir = mkdtempSync(join(tmpdir(), 'poki-preflight-sample-'))
  temporary.push(dir)
  cpSync(SAMPLE, join(dir, 'game'), { recursive: true })
  rmSync(join(dir, 'game', 'poki-preflight.json'))
  writeFileSync(join(dir, 'game', 'faults.js'), `window.FAULTS = ${JSON.stringify(faults)}\n`)
  for (const [name, text] of Object.entries(extraFiles)) writeFileSync(join(dir, 'game', name), text)
  const build = openBuild(join(dir, 'game'))
  const evidence = await gather(build, config, { outDir: join(dir, 'out') })
  return judge(RULES, evidence)
}

const statusOf = (judgement: Judgement, rule: string): string => judgement.rules.find(item => item.id === rule)?.status ?? 'missing'
const notPassing = (judgement: Judgement): string[] => judgement.rules.filter(rule => rule.status !== 'pass').map(rule => `${rule.id}: ${rule.status}`)

/** Each switch, the rule it must trip, and how hard. */
const FAULTS: Array<[fault: string, rule: string, status: string]> = [
  ['start-on-load', 'sdk.gameplay-start-on-input', 'fail'],
  ['loading-finished-twice', 'sdk.loading-finished', 'fail'],
  ['double-start', 'sdk.no-repeated-events', 'fail'],
  ['bad-measure', 'sdk.measure-arguments', 'warn'],
  ['no-break-on-unpause', 'ads.break-before-resume', 'fail'],
  ['no-stop-before-break', 'ads.stop-before-break', 'fail'],
  ['start-during-ad', 'ads.no-events-during-break', 'fail'],
  ['sound-during-ad', 'ads.silent-during-break', 'fail'],
  ['green-reward', 'rewarded.not-green', 'fail'],
  ['no-icon', 'rewarded.video-icon', 'fail'],
  ['no-ad-message', 'rewarded.no-fill-silent', 'fail'],
  ['package-link', 'links.into-package', 'fail'],
  ['plain-external-link', 'links.external-via-sdk', 'warn'],
  ['pulsing-button', 'ui.still-buttons', 'warn'],
  ['fixed-size', 'display.fits-frame', 'fail'],
  ['external-font', 'network.no-external-requests', 'fail'],
  ['throws', 'runtime.no-errors', 'fail'],
  ['storage-crash', 'storage.blocked-ok', 'fail']
]

describe.skipIf(findChrome() === undefined)('the sample game in Chrome', () => {
  it.concurrent('passes every rule as it is', async () => {
    expect(notPassing(await check([]))).toEqual([])
  }, 90000)

  for (const [fault, rule, status] of FAULTS) {
    it.concurrent(`${fault} trips ${rule}`, async () => {
      expect(statusOf(await check([fault]), rule)).toBe(status)
    }, 90000)
  }

  it.concurrent('a root-relative path and a source map trip the package rules', async () => {
    const judgement = await check([], { 'extra.css': 'body { background-image: url(/bg.png) }', 'game.js.map': '{}' })
    expect(statusOf(judgement, 'package.relative-urls')).toBe('fail')
    expect(statusOf(judgement, 'package.no-dev-files')).toBe('warn')
  }, 90000)
})
