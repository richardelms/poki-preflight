#!/usr/bin/env node
/**
 * poki-preflight: check a web game build against Poki's rules before uploading it.
 *
 * The result goes to stdout as one document (TOON by default, JSON with --format json); progress and the summary
 * for a person go to stderr. Exit 0: no rule failed. Exit 1: a rule failed. Exit 2: the tool could not run.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { crownLoad } from './crown-load.js'
import { profile, economics, envelope } from './diagnostics.js'
import { Browser } from './browser/chrome.js'
import { Session, sleep } from './browser/session.js'
import { CONFIG_FILE, ConfigError, loadConfig } from './config.js'
import { judge } from './findings.js'
import { openBuild } from './package/open.js'
import { buildReport, render, summary, type Format } from './report.js'
import { RULES } from './rules/index.js'
import { gather } from './runner.js'
import { runSteps } from './scenario.js'
import { serveBuild } from './serve.js'
import { formatEvent, type AdOutcome } from './timeline.js'

const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const HELP = `poki-preflight ${VERSION}
Check a web game build against Poki's rules before uploading it.

Usage
  poki-preflight check [build]     Run every rule against a build folder or ZIP.
  poki-preflight run [build]       Play one scenario and print what the game told the SDK.
  poki-preflight performance [build]  Frame timing JSON; --runs 3 --seconds 5 --cpu 1 --slow
  poki-preflight startup [build]      Startup milestones and resources JSON
  poki-preflight economics file.json  Cost model from explicit assumptions
  poki-preflight rules             List every rule, where it comes from and how to fix it.
  poki-preflight init              Write a starter ${CONFIG_FILE}.

Options
  --config <path>      Config file. Default: ./${CONFIG_FILE} if there is one.
  --format toon|json   Output format. Default: toon.
  --out <dir>          Where screenshots and timelines go. Default: .poki-preflight
  --only <name>        check: run only this scenario (repeatable). run: the scenario to play.
  --ads <outcome>      run: what ads do: fill (default), no-fill, reject, hang, slow.
  --quiet              No progress or summary on stderr.

The build is the folder that holds index.html, or a ZIP of it. It may also be set as "build" in the config.
Nothing is uploaded and no network is used: the Poki SDK is replaced by a local stand-in that records every call.
`

class UsageError extends Error {}

function fail (code: string, message: string, format: Format): never {
  process.stdout.write(render({ error: { code, message } }, format))
  process.stderr.write(`${message}\n`)
  process.exit(2)
}

async function main (): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      runs: { type: 'string', default: '3' },
      seconds: { type: 'string', default: '5' },
      cpu: { type: 'string', default: '1' },
      url: { type: 'string', default: 'ws://127.0.0.1:3001/ws' },
      rooms: { type: 'string', default: '1' },
      seats: { type: 'string', default: '1' },
      warm: { type: 'boolean', default: false },
      slow: { type: 'boolean', default: false },
      format: { type: 'string', default: 'toon' },
      out: { type: 'string', default: '.poki-preflight' },
      only: { type: 'string', multiple: true },
      ads: { type: 'string', default: 'fill' },
      quiet: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false }
    }
  })
  const format: Format = values.format === 'json' ? 'json' : 'toon'
  const say = (message: string): void => { if (!values.quiet) process.stderr.write(`${message}\n`) }
  const [command, buildArgument] = positionals
  if (values.version) { process.stdout.write(`${VERSION}\n`); return 0 }
  if (values.help || command === undefined || command === 'help') { process.stdout.write(HELP); return 0 }

  try {
    if (command === 'crown-load') {
      if (!buildArgument) throw new UsageError('Pass the Crown City checkout')
      process.stdout.write(JSON.stringify(await crownLoad(buildArgument, values.url, Number(values.rooms), Number(values.seats), Number(values.seconds)), null, 2) + '\n')
      return 0
    }
    if (command === 'economics') {
      if (!buildArgument) throw new UsageError('Pass an assumptions JSON file')
      const assumptions = JSON.parse(readFileSync(buildArgument, 'utf8'))
      process.stdout.write(JSON.stringify(envelope(command, { assumptions, result: economics(assumptions) }), null, 2) + '\n')
      return 0
    }
    if (command === 'performance' || command === 'startup') {
      const loaded = loadConfig(values.config)
      const source = buildArgument ?? (loaded.config.build ? resolve(loaded.dir, loaded.config.build) : undefined)
      if (!source) throw new UsageError('Pass a build folder or ZIP')
      const runs = Number(values.runs); const seconds = Number(values.seconds); const cpu = Number(values.cpu)
      if (!Number.isInteger(runs) || runs < 1 || runs > 10 || !Number.isFinite(seconds) || seconds < 1 || seconds > 60 || !Number.isFinite(cpu) || cpu < 1 || cpu > 20) throw new UsageError('runs: 1–10, seconds: 1–60, cpu: 1–20')
      process.stdout.write(JSON.stringify(await profile(command, source, loaded.config, { runs, seconds, cpu, slow: values.slow, warm: values.warm, scenario: values.only?.[0] }), null, 2) + '\n')
      return 0
    }
    if (command === 'rules') {
      process.stdout.write(render({ data: RULES.map(rule => ({ id: rule.id, rule: rule.title, source: rule.source, fix: rule.fix })), meta: { tool: 'poki-preflight', version: VERSION } }, format))
      return 0
    }

    if (command === 'init') {
      const target = resolve(CONFIG_FILE)
      if (existsSync(target)) throw new UsageError(`${CONFIG_FILE} already exists.`)
      writeFileSync(target, JSON.stringify(STARTER, null, 2) + '\n')
      process.stdout.write(render({ data: { created: target, next: 'Set "build", make "ready" start a game, and give each scenario the steps a player would take. Then run: poki-preflight check' } }, format))
      return 0
    }

    if (command !== 'check' && command !== 'run') throw new UsageError(`Unknown command "${command}". Run poki-preflight --help.`)

    const loaded = loadConfig(values.config)
    const source = buildArgument ?? (loaded.config.build !== undefined ? resolve(loaded.dir, loaded.config.build) : undefined)
    if (source === undefined) throw new UsageError('No build given. Pass a folder or ZIP, or set "build" in the config.')
    const build = openBuild(source)
    const started = Date.now()
    try {
      if (command === 'check') {
        const outDir = resolve(values.out)
        const notes: string[] = []
        if (loaded.path === null) notes.push(`No ${CONFIG_FILE} found, so only what loading the game shows was checked. Run "poki-preflight init" to describe how to start a game and reach its ad breaks.`)
        const evidence = await gather(build, loaded.config, { outDir, ...(values.only !== undefined ? { only: values.only } : {}), onProgress: say })
        const judgement = judge(RULES, evidence, loaded.config.ignore)
        const report = buildReport(evidence, judgement, { tool: 'poki-preflight', version: VERSION, config: loaded.path, outDir, durationMs: Date.now() - started, notes })
        writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2))
        process.stdout.write(render(report, format))
        if (!values.quiet) process.stderr.write(`\n${summary(report)}`)
        return report.data.result === 'fail' ? 1 : 0
      }

      // run: one scenario, and the timeline as it happened.
      const name = values.only?.[0]
      const scenario = name !== undefined ? loaded.config.scenarios?.find(item => item.name === name) : undefined
      if (name !== undefined && scenario === undefined) throw new UsageError(`No scenario named "${name}" in the config.`)
      const steps = [...(scenario?.from === 'menu' ? [] : loaded.config.ready ?? []), ...(scenario?.steps ?? [])]
      const outcome = values.ads as AdOutcome
      let session: Session | undefined
      const server = await serveBuild(build.dir, served => { if (served.status === 200) session?.served(served.path, served.bytes, served.at) })
      const browser = await Browser.launch()
      try {
        session = await Session.open(browser, server, { ads: { commercial: outcome, rewarded: outcome }, ...(loaded.config.seed !== undefined ? { seed: loaded.config.seed } : {}) })
        await session.navigate()
        const ready = await session.waitForSdk('gameLoadingFinished', loaded.config.loadTimeoutMs ?? 30000) !== null
        const results = ready ? await runSteps(session, steps) : []
        if (ready && outcome !== 'hang') await session.waitForBreakEnd(12000)
        await sleep(1500)
        const events = session.timeline.sorted().filter(event => !(event.kind === 'request' && event.name === 'local') && event.kind !== 'screen')
        const failed = results.find(result => !result.ok)
        process.stdout.write(render({
          data: {
            loaded: ready,
            steps: failed !== undefined ? `stopped: ${failed.problem ?? 'a step failed'}` : `${results.length} ok`,
            timeline: events.map(formatEvent)
          },
          meta: { tool: 'poki-preflight', version: VERSION, scenario: scenario?.name ?? null, ads: outcome }
        }, format))
        return 0
      } finally {
        await session?.close().catch(() => {})
        await browser.close()
        await server.close()
      }
    } finally {
      build.close()
    }
  } catch (error) {
    if (error instanceof UsageError) fail('USAGE', error.message, format)
    if (error instanceof ConfigError) fail('CONFIG', error.message, format)
    fail('TOOL_ERROR', (error as Error).message, format)
  }
}

const STARTER = {
  build: './dist',
  seed: {},
  ready: [
    { click: { selector: '#play' } },
    { waitForSdk: 'gameplayStart' }
  ],
  scenarios: [
    {
      name: 'pause and unpause',
      expect: 'commercialBreak',
      steps: [
        { waitMs: 1500 },
        { press: 'Escape' },
        { waitForSdk: 'gameplayStop' },
        { press: 'Escape' },
        { waitForSdk: 'gameplayStart' }
      ]
    },
    {
      name: 'rewarded offer',
      from: 'menu',
      expect: 'rewardedBreak',
      steps: [
        { click: { selector: '#watch-ad' } },
        { waitForSdk: 'rewardedBreak' }
      ]
    }
  ],
  ignore: []
}

process.exitCode = await main()
