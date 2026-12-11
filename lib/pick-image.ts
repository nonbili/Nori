import { shrinkScreenshot } from './screenshot-shrink'
import { bytesToBase64, PICKED_IMAGE_MAX_ASPECT } from './screenshot-sync'

let available = true
/**
 * Off in Firefox's toolbar popup, which closes as soon as a file chooser opens, losing the pick.
 * Its tab view still offers it.
 */
export function setPreviewImagePicking(value: boolean) {
  available = value
}
export function canPickPreviewImage() {
  return available
}

/**
 * Asks for an image file and returns it as a JPEG data URL, shrunk like a synced screenshot, or
 * undefined when the picker is dismissed. `onBusy` runs once a file is chosen, before the slower
 * shrink: not as the dialog opens, as a browser that never reports a cancel would leave it busy.
 * Web, extension and desktop.
 */
export function pickPreviewImage(onBusy?: () => void): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.addEventListener('cancel', () => resolve(undefined), { once: true })
    input.addEventListener(
      'change',
      () => {
        const file = input.files?.[0]
        if (!file) return resolve(undefined)
        onBusy?.()
        const objectUrl = URL.createObjectURL(file)
        shrinkScreenshot(objectUrl, PICKED_IMAGE_MAX_ASPECT)
          .then((bytes) => resolve(`data:image/jpeg;base64,${bytesToBase64(bytes)}`), reject)
          .finally(() => URL.revokeObjectURL(objectUrl))
      },
      { once: true },
    )
    input.click()
  })
}
