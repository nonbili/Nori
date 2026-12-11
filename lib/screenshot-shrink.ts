import { SCREENSHOT_QUALITY, SCREENSHOT_WIDTH } from './screenshot-sync'

// Runs in the extension's service worker too, so it cannot use the DOM. With `maxAspect`, only the
// top of a very tall image is kept, at most that many times as tall as it is wide.
export async function shrinkScreenshot(imageUri: string, maxAspect?: number) {
  const source = await (await fetch(imageUri)).blob()
  const bitmap = await createImageBitmap(source)
  const width = Math.min(bitmap.width, SCREENSHOT_WIDTH)
  const scaledHeight = Math.max(1, Math.round((bitmap.height * width) / bitmap.width))
  const height = maxAspect ? Math.min(scaledHeight, Math.round(width * maxAspect)) : scaledHeight
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('screenshot_shrink_failed')
  // JPEG has no alpha, and a page's transparent background would turn black.
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  context.drawImage(bitmap, 0, 0, width, scaledHeight)
  bitmap.close()
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: SCREENSHOT_QUALITY })
  return new Uint8Array(await blob.arrayBuffer())
}
