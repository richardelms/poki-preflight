/** The package itself, and how the game behaves on the network and without storage. */
import { excerpt, sdkCalls, type RunEvidence } from '../evidence.js'
import type { Problem, Rule } from '../findings.js'

const REQUIREMENTS = 'https://developers.poki.com/guide/requirements-quality'
const MB = 1024 * 1024
const megabytes = (bytes: number): string => `${(bytes / MB).toFixed(2)} MB`

const each = (runs: RunEvidence[], find: (run: RunEvidence) => Problem[]): Problem[] =>
  runs.flatMap(run => find(run).map(problem => ({ run: run.id, ...problem })))

/** Bytes of the build fetched before the game said it had loaded. */
function initialBytes (run: RunEvidence): number | null {
  const loaded = sdkCalls(run, 'gameLoadingFinished')[0]
  if (loaded === undefined) return null
  return run.events
    .filter(event => event.kind === 'request' && event.name === 'local' && event.t <= loaded.t)
    .reduce((sum, event) => sum + Number(event.detail?.bytes ?? 0), 0)
}

export const packageRules: Rule[] = [
  {
    id: 'package.index-html',
    title: 'index.html is at the root of the package.',
    source: { kind: 'cli', url: 'https://github.com/poki/poki-cli', quote: 'The ZIP must be no larger than 1 GiB and contain index.html' },
    fix: 'Upload the folder that directly contains index.html.',
    check: ({ build }) => ({
      exercised: true,
      problems: build.files.some(file => file.path === 'index.html') ? [] : [{ severity: 'fail', message: 'There is no index.html at the root of the build.' }]
    })
  },
  {
    id: 'package.no-dev-files',
    title: 'No source maps, TypeScript sources or system files are in the package.',
    source: { kind: 'tool', note: 'Development files add download size for nothing and expose the source.' },
    fix: 'Turn source maps off for the Poki build and exclude everything that is not needed to run the game.',
    check: ({ build }) => ({
      exercised: true,
      problems: build.files
        .filter(file => /\.(map|ts|tsx)$/.test(file.path) || /(^|\/)(\.DS_Store|Thumbs\.db|\.git|node_modules)(\/|$)/.test(file.path))
        .filter(file => !file.path.endsWith('.d.ts'))
        .map(file => ({ severity: 'warn' as const, message: `Development file in the package: ${file.path}.`, evidence: { file: file.path } }))
    })
  },
  {
    id: 'package.relative-urls',
    title: 'HTML and CSS refer to the package\'s files by relative paths.',
    source: { kind: 'tool', note: 'Poki serves a game from a folder, not from the root of a domain, so a path that begins with "/" points outside the game.' },
    fix: 'Use relative paths ("./assets/x.png"). With Vite, set base: "./" for the Poki build.',
    check: ({ build }) => ({
      exercised: Object.keys(build.text).length > 0,
      why: 'The build has no HTML or CSS files.',
      problems: Object.entries(build.text).flatMap(([path, text]) => {
        const match = /(?:src|href)=["']\/(?!\/)[^"']*|url\(["']?\/(?!\/)[^)"']*/.exec(text)
        return match === null ? [] : [{ severity: 'fail' as const, message: `Root-relative path in ${path}: ${match[0].slice(0, 80)}`, key: path, evidence: { file: path } }]
      })
    })
  },
  {
    id: 'package.size',
    title: 'The whole game is at most 8 MB and what loads before play is at most 5 MB.',
    source: { kind: 'doc', url: 'https://developers.poki.com/guide/web-engine', quote: 'File size is important; for a good web game the initial download should not exceed 5MB and 8MB in total.' },
    fix: 'Compress art and audio, drop unused assets, and load what the first minute of play does not need after gameLoadingFinished().',
    check: ({ build, runs }) => {
      const problems: Problem[] = []
      if (build.totalBytes > 8 * MB) problems.push({ severity: 'warn', message: `The build is ${megabytes(build.totalBytes)} in total; Poki's guidance is 8 MB.`, key: 'total' })
      const passive = runs.find(run => run.kind === 'passive')
      const initial = passive !== undefined ? initialBytes(passive) : null
      if (initial !== null && initial > 5 * MB) problems.push({ severity: 'warn', message: `${megabytes(initial)} was downloaded before gameLoadingFinished(); Poki's guidance is 5 MB.`, key: 'initial', ...(passive !== undefined ? { run: passive.id } : {}) })
      return { exercised: true, problems }
    }
  },
  {
    id: 'network.no-external-requests',
    title: 'The game requests nothing from other hosts.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: 'Poki blocks all external requests by default. Bundle fonts, assets, and libraries into your build.' },
    fix: 'Bundle the file into the build. If the game truly needs the host, ask Poki to allow it for your game.',
    check: ({ runs }) => ({
      exercised: runs.length > 0,
      problems: each(runs, run => run.events
        .filter(event => event.kind === 'request' && event.name === 'external')
        .map(event => {
          const url = String(event.detail?.url ?? '')
          let host = url
          try { host = new URL(url).host } catch { /* keep the raw address */ }
          return { severity: 'fail' as const, message: `Request to another host: ${host}.`, key: host, evidence: { url, details: { type: event.detail?.type } } }
        }))
    })
  },
  {
    id: 'runtime.no-errors',
    title: 'The game throws no uncaught errors.',
    source: { kind: 'tool', note: 'An uncaught error in a frame or a promise is the commonest cause of a game that stops responding.' },
    fix: 'Fix the error. If it comes from a request that Poki blocks, see network.no-external-requests.',
    check: ({ runs }) => ({
      exercised: runs.length > 0,
      problems: each(runs.filter(run => run.kind !== 'storage-blocked'), run => run.events
        .filter(event => event.kind === 'error')
        .map(event => {
          const message = String(event.detail?.message ?? '').split('\n')[0] ?? ''
          return { severity: event.name === 'uncaught' ? 'fail' as const : 'warn' as const, message: `${event.name === 'uncaught' ? 'Uncaught error' : 'Error logged'}: ${message.slice(0, 200)}`, key: message.slice(0, 120), evidence: { timeline: excerpt(run, event.t - 300, event.t + 50) } }
        }))
    })
  },
  {
    id: 'storage.blocked-ok',
    title: 'The game loads when the browser refuses storage.',
    source: { kind: 'doc', url: REQUIREMENTS, quote: 'Incognito mode restricts localStorage, so wrap localStorage operations in a try/catch. Your game must stay playable.' },
    fix: 'Wrap every read and write of localStorage in try/catch and carry on with defaults when it throws.',
    check: ({ runs }) => {
      const blocked = runs.filter(run => run.kind === 'storage-blocked')
      return {
        exercised: blocked.length > 0,
        why: 'The storage-blocked run was skipped.',
        problems: each(blocked, run => {
          const errors = run.events.filter(event => event.kind === 'error' && event.name === 'uncaught')
          if (!run.loaded) return [{ severity: 'fail', message: 'With localStorage blocked, the game never finished loading.', evidence: { timeline: errors.map(event => String(event.detail?.message ?? '').split('\n')[0] ?? '').slice(0, 5) } }]
          const first = errors[0]
          if (first !== undefined) return [{ severity: 'fail', message: `With localStorage blocked, the game threw: ${(String(first.detail?.message ?? '').split('\n')[0] ?? '').slice(0, 200)}`, evidence: { timeline: excerpt(run, first.t - 300, first.t + 50) } }]
          return []
        })
      }
    }
  }
]
