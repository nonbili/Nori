import * as FileSystem from 'expo-file-system/legacy'
import { ImageManipulator, SaveFormat, type ImageRef } from 'expo-image-manipulator'
import { base64ToBytes, SCREENSHOT_QUALITY, SCREENSHOT_WIDTH } from './screenshot-sync'

/**
 * The image decoded no wider than a synced screenshot, which never enlarges it, and with its top
 * kept at most `maxAspect` times as tall as it is wide. Decoding small keeps a 50 MP photo from
 * ever being held in memory at full size. The caller releases it.
 */
export async function loadShrunk(imageUri: string, maxAspect?: number): Promise<ImageRef> {
  const context = ImageManipulator.manipulate(imageUri, { maxWidth: SCREENSHOT_WIDTH })
  let image: ImageRef
  try {
    image = await context.renderAsync()
  } finally {
    context.release()
  }
  const maxHeight = maxAspect ? Math.round(image.width * maxAspect) : Infinity
  if (image.height <= maxHeight) return image
  const crop = ImageManipulator.manipulate(image).crop({ originX: 0, originY: 0, width: image.width, height: maxHeight })
  try {
    return await crop.renderAsync()
  } finally {
    crop.release()
    image.release()
  }
}

export async function shrinkScreenshot(imageUri: string, maxAspect?: number) {
  const image = await loadShrunk(imageUri, maxAspect)
  try {
    const { base64, uri } = await image.saveAsync({ format: SaveFormat.JPEG, compress: SCREENSHOT_QUALITY, base64: true })
    // Only the bytes are kept: the file it also writes would pile up in the cache.
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {})
    if (!base64) throw new Error('screenshot_shrink_failed')
    return base64ToBytes(base64)
  } finally {
    image.release()
  }
}
