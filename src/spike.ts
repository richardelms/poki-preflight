/**
 * Day-one spike: open a build, run a few steps given on the command line as JSON, and print the timeline.
 * Replaced by the real `run` command once the pieces are proven.
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { Browser } from './browser/chrome.js'
import { Session, sleep } from './browser/session.js'
import { openBuild } from './package/open.js'
import { runSteps, type Step } from './scenario.js'
import { serveBuild } from './serve.js'
import { formatEvent } from './timeline.js'

const [source, stepsJson, optionsJson] = process.argv.slice(2)
if (source === undefined) throw new Error('usage: spike <build> [steps-json] [options-json]')

const build = openBuild(source)
const session0 = { served: 0 }
const server = await serveBuild(build.dir, () => { session0.served++ })
const browser = await Browser.launch()
try {
  const session = await Session.open(browser, server, optionsJson !== undefined ? JSON.parse(optionsJson) : {})
  await session.navigate()
  const loaded = await session.waitForSdk('gameLoadingFinished', 30000)
  console.log(loaded === null ? 'gameLoadingFinished never fired' : `loaded at ${loaded.t} ms`)
  const steps: Step[] = stepsJson !== undefined ? JSON.parse(stepsJson) : []
  for (const result of await runSteps(session, steps)) if (!result.ok) console.log(`STEP FAILED: ${result.problem ?? ''}`)
  await sleep(1500)
  for (const event of session.timeline.sorted()) {
    if (event.kind === 'request' && event.name === 'local') continue
    console.log(formatEvent(event))
  }
  console.log('audio:', JSON.stringify(await session.js('window.__pp.audioSample()')))
  mkdirSync('.poki-preflight', { recursive: true })
  writeFileSync('.poki-preflight/spike.png', await session.screenshot())
  await session.close()
} finally {
  await browser.close()
  await server.close()
  build.close()
}
