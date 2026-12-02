import { describe, expect, it } from 'vitest'
import { colourStats, crop, decodePng, encodePng, type Image } from '../src/png.js'

function solid (width: number, height: number, paint: (x: number, y: number) => [number, number, number]): Image {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([...paint(x, y), 255], (y * width + x) * 4)
  }
  return { width, height, data }
}

describe('png', () => {
  it('reads back what it writes', () => {
    const image = solid(7, 5, (x, y) => [x * 30, y * 40, (x + y) * 10])
    const decoded = decodePng(encodePng(image))
    expect(decoded.width).toBe(7)
    expect(decoded.height).toBe(5)
    expect([...decoded.data]).toEqual([...image.data])
  })

  it('cuts out a piece and clamps it to the image', () => {
    const image = solid(10, 10, (x, y) => [x, y, 0])
    const piece = crop(image, { x: 8, y: 8, width: 5, height: 5 })
    expect([piece.width, piece.height]).toEqual([2, 2])
    expect([...piece.data.slice(0, 3)]).toEqual([8, 8, 0])
  })

  it('refuses what is not a PNG', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow('Not a PNG')
  })
})

describe('colourStats', () => {
  it('calls a green button green and a blue one blue', () => {
    expect(colourStats(solid(20, 10, () => [63, 138, 58])).dominant).toBe('green')
    expect(colourStats(solid(20, 10, () => [63, 138, 58])).green).toBe(1)
    expect(colourStats(solid(20, 10, () => [40, 90, 200])).dominant).toBe('blue')
    expect(colourStats(solid(20, 10, () => [40, 90, 200])).green).toBe(0)
  })

  it('sees a dark green tint as green', () => {
    // A 14% green wash over near-black, as a "ghost" button has.
    const stats = colourStats(solid(20, 10, () => [26, 40, 27]))
    expect(stats.dominant).toBe('green')
    expect(stats.coloured).toBe(1)
  })

  it('gives grey, black and white no colour', () => {
    for (const shade of [0, 128, 255]) expect(colourStats(solid(4, 4, () => [shade, shade, shade])).coloured).toBe(0)
  })

  it('reports how much of the picture has a colour', () => {
    const half = colourStats(solid(10, 10, x => x < 5 ? [0, 200, 0] : [30, 30, 30]))
    expect(half.coloured).toBeCloseTo(0.5)
    expect(half.green).toBe(1)
  })
})
