/**
 * Just enough PNG to look at a screenshot: read one Chrome wrote, cut a piece out, write the piece, and say what
 * colours are in it. Colour is judged from pixels, not CSS, so a gradient, a tinted border or a button painted on
 * a canvas is seen as a player sees it.
 */
import { deflateSync, inflateSync } from 'node:zlib'

export interface Image {
  width: number
  height: number
  /** RGBA, 4 bytes a pixel, row by row. */
  data: Uint8Array
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Reads an 8-bit RGB or RGBA PNG that is not interlaced (what Chrome's screenshots are). */
export function decodePng (png: Uint8Array): Image {
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength)
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG')
  let width = 0
  let height = 0
  let channels = 0
  const chunks: Buffer[] = []
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const body = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      const depth = body[8]
      const colour = body[9]
      if (depth !== 8 || (colour !== 2 && colour !== 6) || body[12] !== 0) throw new Error('Unsupported PNG (needs 8-bit RGB or RGBA, not interlaced)')
      channels = colour === 6 ? 4 : 3
    } else if (type === 'IDAT') {
      chunks.push(body)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  const raw = inflateSync(Buffer.concat(chunks))
  const stride = width * channels
  const data = new Uint8Array(width * height * 4)
  const previous = new Uint8Array(stride)
  const row = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1)
    const filter = raw[start] ?? 0
    for (let x = 0; x < stride; x++) {
      const value = raw[start + 1 + x] ?? 0
      const left = x >= channels ? row[x - channels] ?? 0 : 0
      const up = previous[x] ?? 0
      const upLeft = x >= channels ? previous[x - channels] ?? 0 : 0
      let predicted = 0
      if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = (left + up) >> 1
      else if (filter === 4) {
        const estimate = left + up - upLeft
        const a = Math.abs(estimate - left)
        const b = Math.abs(estimate - up)
        const c = Math.abs(estimate - upLeft)
        predicted = a <= b && a <= c ? left : b <= c ? up : upLeft
      }
      row[x] = (value + predicted) & 0xff
    }
    for (let x = 0; x < width; x++) {
      const from = x * channels
      const to = (y * width + x) * 4
      data[to] = row[from] ?? 0
      data[to + 1] = row[from + 1] ?? 0
      data[to + 2] = row[from + 2] ?? 0
      data[to + 3] = channels === 4 ? row[from + 3] ?? 255 : 255
    }
    previous.set(row)
  }
  return { width, height, data }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc (bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk (type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, tail])
}

export function encodePng (image: Image): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(image.width, 0)
  header.writeUInt32BE(image.height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  const stride = image.width * 4
  const raw = Buffer.alloc((stride + 1) * image.height)
  for (let y = 0; y < image.height; y++) raw.set(image.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array(0))])
}

/** A piece of an image; the rectangle is clamped to what is there. */
export function crop (image: Image, rect: { x: number, y: number, width: number, height: number }): Image {
  const x0 = Math.max(0, Math.min(image.width - 1, Math.floor(rect.x)))
  const y0 = Math.max(0, Math.min(image.height - 1, Math.floor(rect.y)))
  const width = Math.max(1, Math.min(image.width - x0, Math.ceil(rect.width)))
  const height = Math.max(1, Math.min(image.height - y0, Math.ceil(rect.height)))
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const from = ((y0 + y) * image.width + x0) * 4
    data.set(image.data.subarray(from, from + width * 4), y * width * 4)
  }
  return { width, height, data }
}

export interface ColourStats {
  /** Share of all pixels that have a colour at all (are not grey, black or white). */
  coloured: number
  /** Of the coloured pixels, the share that are green. */
  green: number
  /** The commonest hue among coloured pixels, as a plain name. */
  dominant: string
}

const HUES: Array<[name: string, from: number, to: number]> = [
  ['red', 345, 360], ['red', 0, 15], ['orange', 15, 45], ['yellow', 45, 70], ['green', 70, 170],
  ['cyan', 170, 200], ['blue', 200, 260], ['purple', 260, 300], ['pink', 300, 345]
]

function hueName (hue: number): string {
  for (const [name, from, to] of HUES) if (hue >= from && hue < to) return name
  return 'red'
}

/** What colours a player would say this piece of screen is. */
export function colourStats (image: Image): ColourStats {
  const counts = new Map<string, number>()
  let coloured = 0
  const total = image.width * image.height
  for (let index = 0; index < total; index++) {
    const r = (image.data[index * 4] ?? 0) / 255
    const g = (image.data[index * 4 + 1] ?? 0) / 255
    const b = (image.data[index * 4 + 2] ?? 0) / 255
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const delta = max - min
    // Grey, near-black and near-white have no hue worth naming.
    if (max < 0.1 || delta / max < 0.2 || delta < 0.04) continue
    let hue = 0
    if (max === r) hue = ((g - b) / delta) % 6
    else if (max === g) hue = (b - r) / delta + 2
    else hue = (r - g) / delta + 4
    hue = (hue * 60 + 360) % 360
    coloured++
    const name = hueName(hue)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  let dominant = 'none'
  let most = 0
  for (const [name, count] of counts) if (count > most) { most = count; dominant = name }
  return {
    coloured: total === 0 ? 0 : coloured / total,
    green: coloured === 0 ? 0 : (counts.get('green') ?? 0) / coloured,
    dominant
  }
}
