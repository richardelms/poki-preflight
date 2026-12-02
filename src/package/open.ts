/**
 * Opens the thing that would be uploaded: a build folder or a ZIP of one. A ZIP is unpacked to a temporary folder,
 * and a single wrapping folder inside it is stepped into, as Poki's own upload does.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { unzipSync } from 'fflate'

export interface BuildFile { path: string, bytes: number }

export interface Build {
  /** What was given: the folder or the ZIP. */
  source: string
  /** The folder holding `index.html` (or where it should be). */
  dir: string
  files: BuildFile[]
  totalBytes: number
  /** The ZIP's own size, when a ZIP was given. */
  zipBytes?: number
  close: () => void
}

function walk (dir: string, root = dir): BuildFile[] {
  const files: BuildFile[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(path, root))
    else if (entry.isFile()) files.push({ path: relative(root, path).split(sep).join('/'), bytes: statSync(path).size })
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

/** A ZIP that wraps the build in one folder: the folder to step into. */
function wrappedRoot (dir: string): string {
  if (existsSync(join(dir, 'index.html'))) return dir
  const entries = readdirSync(dir, { withFileTypes: true }).filter(entry => entry.name !== '__MACOSX' && entry.name !== '.DS_Store')
  const only = entries[0]
  if (entries.length === 1 && only?.isDirectory() === true && existsSync(join(dir, only.name, 'index.html'))) return join(dir, only.name)
  return dir
}

export function openBuild (source: string): Build {
  const path = resolve(source)
  if (!existsSync(path)) throw new Error(`No build at ${source}`)
  const describe = (dir: string, extra: Partial<Build>): Build => {
    const files = walk(dir)
    return { source: path, dir, files, totalBytes: files.reduce((sum, file) => sum + file.bytes, 0), close: () => {}, ...extra }
  }
  if (statSync(path).isDirectory()) return describe(path, {})
  if (!path.toLowerCase().endsWith('.zip')) throw new Error(`${source} is neither a folder nor a .zip`)

  const temporary = mkdtempSync(join(tmpdir(), 'poki-preflight-build-'))
  const archive = readFileSync(path)
  for (const [name, bytes] of Object.entries(unzipSync(archive))) {
    if (name.endsWith('/')) continue
    const target = resolve(temporary, name)
    // A ZIP entry must never write outside the folder it is unpacked to.
    if (!target.startsWith(temporary + sep)) throw new Error(`Unsafe path in ZIP: ${name}`)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
  return describe(wrappedRoot(temporary), {
    zipBytes: archive.length,
    close: () => { try { rmSync(temporary, { recursive: true, force: true }) } catch { /* nothing to remove */ } }
  })
}
