/**
 * Serves a build folder the way a portal does: under a nested path (so root-relative URLs break here as they would
 * there), with nothing cached, and with a record of every file sent.
 */
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.pck': 'application/octet-stream',
  '.unityweb': 'application/octet-stream'
}

/** Engines that ship pre-compressed files (Unity, Godot) name them `file.ext.br` or `file.ext.gz`. */
const ENCODED: Record<string, string> = { '.br': 'br', '.gz': 'gzip' }

export interface Served { path: string, bytes: number, at: number, status: number }

export interface BuildServer {
  /** `http://127.0.0.1:<port>` */
  origin: string
  /** The path the build's `index.html` is served from, ending in a slash. */
  base: string
  /** The page to open. */
  url: string
  close: () => Promise<void>
}

export async function serveBuild (root: string, onServed: (served: Served) => void = () => {}, cacheable = false): Promise<BuildServer> {
  const folder = resolve(root)
  const base = '/games/preflight/build/'
  const server: Server = createServer((request, response) => {
    const at = Date.now()
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)
    const send = (status: number, headers: Record<string, string> = {}, body: Buffer = Buffer.alloc(0)): void => {
      response.writeHead(status, { 'Cache-Control': cacheable ? 'public, max-age=3600' : 'no-store', ...headers }).end(body)
      onServed({ path: pathname, bytes: body.length, at, status })
    }
    if (!pathname.startsWith(base)) { send(404); return }
    let relative = pathname.slice(base.length)
    if (relative === '' || relative.endsWith('/')) relative += 'index.html'
    const file = join(folder, relative)
    if (!file.startsWith(folder + sep) || !existsSync(file) || statSync(file).isDirectory()) { send(404); return }
    const headers: Record<string, string> = {}
    let extension = extname(file).toLowerCase()
    const encoding = ENCODED[extension]
    if (encoding !== undefined) {
      headers['Content-Encoding'] = encoding
      extension = extname(file.slice(0, -extension.length)).toLowerCase()
    }
    headers['Content-Type'] = MIME[extension] ?? 'application/octet-stream'
    send(200, headers, readFileSync(file))
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('The build server did not start')
  const origin = `http://127.0.0.1:${address.port}`
  return {
    origin,
    base,
    url: `${origin}${base}index.html`,
    close: async () => await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
  }
}
