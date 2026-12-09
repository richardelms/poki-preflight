/** Run only the existing local Crown City load client, never start or deploy a server. */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
export async function crownLoad (checkout: string, url: string, rooms: number, seats: number, seconds: number): Promise<unknown> {
  const target = new URL(url)
  if (target.protocol !== 'ws:' || target.hostname !== '127.0.0.1' || target.username || target.password) throw new Error('Use ws://127.0.0.1:<port>/ws only')
  if (![rooms, seats, seconds].every(Number.isInteger) || rooms < 1 || rooms > 16 || seats < 1 || seats > 16 || seconds < 10 || seconds > 60) throw new Error('rooms 1–16; seats 1–16; seconds 10–60')
  const cwd = resolve(checkout)
  if (!existsSync(join(cwd, 'tools/dev/load-check.mts'))) throw new Error('Crown City load client not found')
  const temp = mkdtempSync(join(tmpdir(), 'preflight-load-'))
  const output = join(temp, 'report.json')
  const healthUrl = new URL('/health', target); healthUrl.protocol = 'http:'
  const observations: Array<{ at: number, players: number, cpu: number }> = []
  let polling = false
  async function sample (): Promise<void> {
    if (polling) return
    polling = true
    try {
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) })
      const h = await response.json() as { players: number, runtime: { cpuCorePercent: number } }
      if (response.ok && Number.isFinite(h.players) && Number.isFinite(h.runtime?.cpuCorePercent)) observations.push({ at: Date.now(), players: h.players, cpu: h.runtime.cpuCorePercent })
    } catch { /* Missing health data is not zero occupancy. */ } finally { polling = false }
  }
  await sample()
  const interval = setInterval(() => { sample().catch(() => {}) }, 1000)
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('pnpm', ['exec', 'tsx', 'tools/dev/load-check.mts', '--url', url, '--rooms', String(rooms), '--seats', String(seats), '--seconds', String(seconds), '--output', output], { cwd, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, LOAD_CODEC_MODULE: '' } })
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('Load client exceeded deadline')) }, (seconds + 15) * 1000)
      child.once('error', error => { clearTimeout(timer); reject(error) })
      child.once('exit', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error('Load client failed')) })
    })
    clearInterval(interval)
    // eslint-disable-next-line no-unmodified-loop-condition
    while (polling) await new Promise(resolve => setTimeout(resolve, 20))
    await sample()
    const occupancy = integrateOccupancy(observations)
    const report = JSON.parse(readFileSync(output, 'utf8'))
    return { schemaVersion: 1, tool: 'workload', createdAt: new Date().toISOString(), meta: { source: 'Crown City local load client', limitations: 'Application payload excludes transport overhead. Player-hours use 1-second sampled connected humans, trapezoidal integration, including startup and cleanup; gaps over 3 seconds are excluded. CPU is server-reported percent of one core. This is a local capacity observation, not a cloud benchmark.' }, data: { occupancy, observations, payloadGBPerPlayerHour: occupancy.playerHours > 0 ? report.stats.bytes / 1e9 / occupancy.playerHours : null, payloadGBPerHour: report.stats.bytes / 1e9 * 3600 / seconds, completedRounds: report.stats.roundEnds, raw: report } }
  } finally { clearInterval(interval); rmSync(temp, { recursive: true, force: true }) }
}

export function integrateOccupancy (samples: Array<{ at: number, players: number, cpu: number }>): { playerHours: number, observedSeconds: number, averagePlayers: number | null, cpuCorePercent: number | null } {
  let seconds = 0; let playerSeconds = 0; let cpuSeconds = 0
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!; const b = samples[i]!
    const dt = (b.at - a.at) / 1000
    if (dt <= 0 || dt > 3) continue
    seconds += dt; playerSeconds += (a.players + b.players) / 2 * dt; cpuSeconds += (a.cpu + b.cpu) / 2 * dt
  }
  return { playerHours: playerSeconds / 3600, observedSeconds: seconds, averagePlayers: seconds ? playerSeconds / seconds : null, cpuCorePercent: seconds ? cpuSeconds / seconds : null }
}
