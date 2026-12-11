import * as ImagePicker from 'expo-image-picker'
import * as FileSystem from 'expo-file-system/legacy'
import { SaveFormat } from 'expo-image-manipulator'
import { flattenPng } from './flatten-png'
import { loadShrunk, shrinkScreenshot } from './screenshot-shrink.native'
import { base64ToBytes, bytesToBase64, PICKED_IMAGE_MAX_ASPECT } from './screenshot-sync'

export function canPickPreviewImage() {
  return true
}

// Types that never carry transparency, so they skip the flattening pass.
const OPAQUE_TYPES = /^image\/(jpe?g|hei[cf])$/i

/**
 * A copy of the image laid over white, already shrunk, in the cache, or undefined when it has no
 * transparency. Re-encoded as PNG first, which also turns a GIF or WebP into one flattenPng reads.
 */
async function flattenedCopy(uri: string) {
  const image = await loadShrunk(uri, PICKED_IMAGE_MAX_ASPECT)
  let png: string | undefined
  try {
    const saved = await image.saveAsync({ format: SaveFormat.PNG, base64: true })
    await FileSystem.deleteAsync(saved.uri, { idempotent: true }).catch(() => {})
    png = saved.base64
  } finally {
    image.release()
  }
  const flat = png ? flattenPng(base64ToBytes(png)) : undefined
  if (!flat) return undefined
  const copy = `${FileSystem.cacheDirectory}preview-flat-${Date.now()}.png`
  await FileSystem.writeAsStringAsync(copy, bytesToBase64(flat), { encoding: FileSystem.EncodingType.Base64 })
  return copy
}

/**
 * Asks for an image from the photo library and returns it as a JPEG data URL, shrunk like a synced
 * screenshot, or undefined when the picker is dismissed. `onBusy` runs as the picker opens: it
 * closes before a cloud photo has been fetched, which can take seconds. The system picker (PHPicker
 * on iOS, the photo picker on Android) needs no permission.
 */
export async function pickPreviewImage(onBusy?: () => void): Promise<string | undefined> {
  onBusy?.()
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 })
  if (result.canceled) return undefined
  const { uri, mimeType } = result.assets[0]
  let flat: string | undefined
  try {
    // An image it cannot flatten still makes a preview, as before, if on black where transparent.
    if (!OPAQUE_TYPES.test(mimeType ?? '')) flat = await flattenedCopy(uri).catch(() => undefined)
    return `data:image/jpeg;base64,${bytesToBase64(await shrinkScreenshot(flat ?? uri, PICKED_IMAGE_MAX_ASPECT))}`
  } finally {
    // The picker's copy in the app cache, and the flattened one.
    if (uri.startsWith('file:')) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {})
    if (flat) await FileSystem.deleteAsync(flat, { idempotent: true }).catch(() => {})
  }
}
