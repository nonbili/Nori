import { convertIndexedToRgb, decode, encode } from 'fast-png'

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

/**
 * Whether the PNG can have transparent pixels, read from its chunk headers without decoding it: an
 * alpha channel (colour types 4 and 6), or a tRNS chunk, which gives a palette alpha or makes one
 * grey or RGB colour transparent.
 */
export function pngHasAlpha(bytes: Uint8Array) {
  if (bytes.length < 33 || SIGNATURE.some((value, index) => bytes[index] !== value)) return false
  const colorType = bytes[25]
  if (colorType === 4 || colorType === 6) return true
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let offset = 8; offset + 8 <= bytes.length; ) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    if (type === 'tRNS') return true
    // tRNS always comes before the image data.
    if (type === 'IDAT' || type === 'IEND') return false
    offset += 12 + length
  }
  return false
}

/** Grey below 8 bits comes from fast-png packed, each row padded to a byte: one value per pixel. */
function unpack(data: ArrayLike<number>, width: number, height: number, depth: number) {
  const rowBytes = Math.ceil((width * depth) / 8)
  const mask = (1 << depth) - 1
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const bit = x * depth
      out[y * width + x] = (data[y * rowBytes + (bit >> 3)] >> (8 - depth - (bit & 7))) & mask
    }
  return out
}

/**
 * The PNG laid over white, without transparency, or undefined when it has none. JPEG has no alpha,
 * and native encoders turn transparent pixels black, so a transparent logo saved as a preview
 * would show on black. The web shrink paints white the same way.
 */
export function flattenPng(bytes: Uint8Array): Uint8Array | undefined {
  if (!pngHasAlpha(bytes)) return undefined
  const image = decode(bytes)
  let data: ArrayLike<number> = image.data
  let channels: number = image.channels
  let depth: number = image.depth
  const pixels = image.width * image.height
  if (image.palette) {
    // Entries carry a fourth, alpha value when the image has a tRNS chunk.
    data = convertIndexedToRgb(image)
    channels = image.palette[0].length
    depth = 8
  } else if ((channels === 1 || channels === 3) && image.transparency?.length) {
    // One colour, given in the image's own sample values, stands for transparent.
    const key = image.transparency
    if (depth < 8) data = unpack(data, image.width, image.height, depth)
    const max = depth === 16 ? 65535 : (1 << depth) - 1
    const withAlpha = depth === 16 ? new Uint16Array(pixels * (channels + 1)) : new Uint8Array(pixels * (channels + 1))
    for (let pixel = 0; pixel < pixels; pixel++) {
      let matches = true
      for (let channel = 0; channel < channels; channel++) {
        const value = data[pixel * channels + channel]
        withAlpha[pixel * (channels + 1) + channel] = value
        if (value !== key[channel]) matches = false
      }
      withAlpha[pixel * (channels + 1) + channels] = matches ? 0 : max
    }
    data = withAlpha
    channels += 1
  }
  if (channels !== 2 && channels !== 4) return undefined
  // Grey below 8 bits only reaches here with a colour key; widen it so it encodes as 8-bit grey.
  const max = depth === 16 ? 65535 : (1 << depth) - 1
  const outDepth = depth === 16 ? 16 : 8
  const outMax = outDepth === 16 ? 65535 : 255
  const colors = channels - 1
  const out = outDepth === 16 ? new Uint16Array(pixels * colors) : new Uint8Array(pixels * colors)
  for (let pixel = 0, from = 0, to = 0; pixel < pixels; pixel++) {
    const alpha = data[from + colors] / max
    for (let channel = 0; channel < colors; channel++)
      out[to++] = Math.round(((data[from + channel] / max) * alpha + (1 - alpha)) * outMax)
    from += channels
  }
  return encode({ width: image.width, height: image.height, data: out, depth: outDepth, channels: colors })
}
