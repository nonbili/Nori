import { describe, expect, it } from 'bun:test'
import { deflateSync } from 'node:zlib'
import { decode, encode } from 'fast-png'
import { flattenPng, pngHasAlpha } from './flatten-png'

// A PNG built by hand, for the kinds fast-png's encoder does not write: palettes, tRNS, low depths.
function png(width: number, height: number, depth: number, colorType: number, rows: number[][], extra: [string, number[]][] = []) {
  const chunk = (type: string, data: number[]) => {
    const body = Buffer.from([...Buffer.from(type, 'latin1'), ...data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(Bun.hash.crc32(body) >>> 0)
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = depth
  header[9] = colorType
  const raw = Buffer.from(rows.flatMap((row) => [0, ...row]))
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', [...header]),
      ...extra.map(([type, data]) => chunk(type, data)),
      chunk('IDAT', [...deflateSync(raw)]),
      chunk('IEND', []),
    ]),
  )
}

const pixels = (bytes: Uint8Array) => {
  const image = decode(bytes)
  return { channels: image.channels, data: [...image.data] }
}

describe('flattenPng', () => {
  it('lays an RGBA image over white and drops its alpha', () => {
    // Opaque dark blue, fully transparent black, and half-transparent black.
    const data = new Uint8Array([20, 40, 120, 255, 0, 0, 0, 0, 0, 0, 0, 128])
    expect(pixels(flattenPng(encode({ width: 3, height: 1, data, channels: 4, depth: 8 }))!)).toEqual({
      channels: 3,
      data: [20, 40, 120, 255, 255, 255, 127, 127, 127],
    })
  })
  it('handles grey with alpha', () => {
    const data = new Uint8Array([0, 0, 200, 255])
    expect(pixels(flattenPng(encode({ width: 2, height: 1, data, channels: 2, depth: 8 }))!)).toEqual({
      channels: 1,
      data: [255, 200],
    })
  })
  it('handles a palette whose tRNS makes an entry transparent', () => {
    const image = png(2, 1, 8, 3, [[0, 1]], [
      ['PLTE', [10, 20, 30, 0, 0, 0]],
      ['tRNS', [255, 0]],
    ])
    expect(pixels(flattenPng(image)!)).toEqual({ channels: 3, data: [10, 20, 30, 255, 255, 255] })
  })
  it('handles an RGB colour key', () => {
    // Three pixels: fast-png refuses an RGB tRNS on an image of fewer pixels than its six bytes.
    const image = png(3, 1, 8, 2, [[0, 0, 0, 5, 6, 7, 0, 0, 1]], [['tRNS', [0, 0, 0, 0, 0, 0]]])
    expect(pixels(flattenPng(image)!)).toEqual({ channels: 3, data: [255, 255, 255, 5, 6, 7, 0, 0, 1] })
  })
  it('handles a packed 1-bit grey colour key across rows', () => {
    // Black is transparent and white stays white; each row is padded to a byte.
    const image = png(3, 2, 1, 0, [[0b01000000], [0b10100000]], [['tRNS', [0, 0]]])
    expect(pixels(flattenPng(image)!)).toEqual({ channels: 1, data: [255, 255, 255, 255, 255, 255] })
    const keyWhite = png(3, 1, 1, 0, [[0b01000000]], [['tRNS', [0, 1]]])
    expect(pixels(flattenPng(keyWhite)!)).toEqual({ channels: 1, data: [0, 255, 0] })
  })
  it('leaves an image without transparency alone, without decoding it', () => {
    expect(flattenPng(encode({ width: 1, height: 1, data: new Uint8Array([1, 2, 3]), channels: 3, depth: 8 }))).toBeUndefined()
    const palette = png(1, 1, 8, 3, [[0]], [['PLTE', [1, 2, 3]]])
    expect(pngHasAlpha(palette)).toBe(false)
    expect(flattenPng(palette)).toBeUndefined()
    expect(pngHasAlpha(new Uint8Array([1, 2, 3]))).toBe(false)
  })
})
