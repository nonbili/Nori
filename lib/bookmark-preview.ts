import { fetchPreviewImage } from './preview-image'
import { getPreviewMeta } from './bookmark'
import { MAX_POST_ASSETS, socialAssetKey, socialKey, socialTarget } from './social-post'
import { readPreview, peekPreview, writePreview, prunePreviews } from './bookmark-preview-storage'
import {
  blockedPreviewStatus,
  previewKey,
  PreviewResponseError,
  type BookmarkPreview,
  type PreviewSource,
} from './bookmark-preview-types'

export { previewSource, type PreviewSource, type BookmarkPreview } from './bookmark-preview-types'
const FAILURE_RETRY_MS = 60 * 60 * 1000
const NETWORK_RETRY_MS = 10000
function retryAt(error: unknown) {
  return Date.now() + (error instanceof PreviewResponseError && error.persistent ? FAILURE_RETRY_MS : NETWORK_RETRY_MS)
}
let capture: ((url: string) => Promise<string>) | undefined
let imageFetch: (url: string, signal?: AbortSignal) => Promise<string> = fetchPreviewImage
export function setPreviewCapture(handler: typeof capture) {
  capture = handler
}
export function setPreviewImageFetch(handler: typeof imageFetch) {
  imageFetch = handler
}
/** An image as a data URL, through the host's image fetch: Go on desktop, where the webview has CORS. */
export function fetchImage(url: string, signal?: AbortSignal) {
  return imageFetch(url, signal)
}
let screenshotOwner: (() => string | undefined) | undefined
/** Who a screenshot taken now belongs to: no one while signed out. */
export function setScreenshotOwner(handler: typeof screenshotOwner) {
  screenshotOwner = handler
}
let screenshotCaptured: (() => void) | undefined
/** Called once a screenshot is saved, for the host to sync it to the other devices. */
export function setScreenshotCaptured(handler: typeof screenshotCaptured) {
  screenshotCaptured = handler
}
// Native only: reads the same metadata from a page rendered in a hidden WebView,
// for sites whose bot protection rejects the plain fetch.
let renderedMeta:
  | ((url: string, signal: AbortSignal) => Promise<{ description: string; imageUrl: string } | null>)
  | undefined
export function setPreviewRenderedMeta(handler: typeof renderedMeta) {
  renderedMeta = handler
}

interface Job {
  key: string
  manual: boolean
  promise: Promise<BookmarkPreview>
  resolve: (preview: BookmarkPreview) => void
  reject: (error: unknown) => void
  controller: AbortController
  consumers: Set<symbol>
  keepAlive: boolean
  run: () => Promise<BookmarkPreview>
}
const pending = new Map<string, Job>()
const automaticQueue: Job[] = []
const manualQueue: Job[] = []
let automaticRunning = 0
let manualRunning = 0
const listeners = new Set<(key: string) => void>()
let liveKeys: Set<string> | undefined
let bookmarkKeys: Set<string> | undefined
const editorKeys = new Map<symbol, Set<string>>()
let pruning = Promise.resolve()
let pruningScheduled = false

function keysForUrls(urls: string[]) {
  const next = new Set<string>()
  for (const url of urls) {
    try {
      next.add(previewKey(url, 'page-image'))
      next.add(previewKey(url, 'screenshot'))
      if (socialTarget(url)) {
        next.add(socialKey(url))
        for (let i = 0; i < MAX_POST_ASSETS; i++) next.add(socialAssetKey(url, i))
      }
    } catch {}
  }
  return next
}
function schedulePruning() {
  if (!bookmarkKeys) return pruning
  const next = new Set(bookmarkKeys)
  for (const keys of editorKeys.values()) for (const key of keys) next.add(key)
  if (liveKeys && liveKeys.size === next.size && [...next].every((key) => liveKeys!.has(key))) return pruning
  liveKeys = next
  for (const [key, job] of pending) if (!next.has(key)) job.controller.abort()
  // Coalesce URL edits/sync bursts rather than pruning every intermediate set.
  if (!pruningScheduled) {
    pruningScheduled = true
    pruning = pruning
      .catch(() => {})
      .then(async () => {
        try {
          let pruned: Set<string>
          do {
            pruned = liveKeys!
            await prunePreviews(pruned)
          } while (pruned !== liveKeys)
        } finally {
          pruningScheduled = false
        }
      })
  }
  return pruning
}
export function updatePreviewBookmarks(urls: string[]) {
  bookmarkKeys = keysForUrls(urls)
  return schedulePruning()
}
// A new or edited URL can be previewed before Save. Keep it only while its
// editor is open; closing an unsaved editor removes the temporary cache entry.
export function retainEditorPreview(url: string) {
  const token = Symbol()
  editorKeys.set(token, keysForUrls([url]))
  void schedulePruning().catch(() => {})
  return () => {
    editorKeys.delete(token)
    void schedulePruning().catch(() => {})
  }
}

function abortError() {
  const error = new Error('preview_cancelled')
  error.name = 'AbortError'
  return error
}
function checkCancelled(signal: AbortSignal) {
  if (signal.aborted) throw abortError()
}

// Two automatic workers and a separate manual lane. Cancelled queued tiles are
// removed immediately; a user refresh never waits behind a scrolling backlog.
function pump(manual: boolean) {
  const queue = manual ? manualQueue : automaticQueue
  while (queue.length && (manual ? manualRunning < 1 : automaticRunning < 2)) {
    const job = queue.shift()!
    if (job.controller.signal.aborted) continue
    if (manual) manualRunning++
    else automaticRunning++
    void job
      .run()
      .then(job.resolve, job.reject)
      .finally(() => {
        if (manual) manualRunning--
        else automaticRunning--
        pump(manual)
      })
  }
}

function subscribe(job: Job, signal?: AbortSignal) {
  if (!signal) {
    job.keepAlive = true
    return job.promise
  }
  if (signal.aborted) {
    if (!job.keepAlive && !job.consumers.size) job.controller.abort()
    return Promise.reject(abortError())
  }
  const consumer = Symbol()
  job.consumers.add(consumer)
  return new Promise<BookmarkPreview>((resolve, reject) => {
    const abort = () => {
      job.consumers.delete(consumer)
      if (!job.keepAlive && !job.consumers.size) job.controller.abort()
      reject(abortError())
    }
    signal.addEventListener('abort', abort, { once: true })
    void job.promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', abort)
      job.consumers.delete(consumer)
    })
  })
}

export function onPreviewChange(listener: (key: string) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** A preview changed outside this module, such as a screenshot arriving from another device. */
export function notifyPreviewChange(key: string) {
  listeners.forEach((listener) => listener(key))
}

export function loadBookmarkPreview(
  url: string,
  source: PreviewSource,
  refresh = false,
  options: { signal?: AbortSignal } = {},
): Promise<BookmarkPreview> {
  // A deliberate text-only choice never starts a page or image request. Reuse any saved description.
  if (source === 'none') return getCachedBookmarkPreview(url, source).then((value) => value ?? { description: '', imageUrl: '', imageUri: '', savedAt: 0 })
  let key: string
  try {
    key = previewKey(url, source)
  } catch (error) {
    return Promise.reject(error)
  }
  if (liveKeys && !liveKeys.has(key)) return Promise.reject(abortError())
  const existing = pending.get(key)
  if (existing) {
    if (!refresh || existing.manual) return subscribe(existing, options.signal)
    // Retry even when the initial load failed. Promote the explicit request by
    // cancelling its automatic predecessor, including one still in the queue.
    existing.controller.abort()
    return existing.promise.catch(() => {}).then(() => loadBookmarkPreview(url, source, true, options))
  }
  if (options.signal?.aborted) return Promise.reject(abortError())

  let resolve!: Job['resolve'], reject!: Job['reject']
  const promise = new Promise<BookmarkPreview>((done, fail) => {
    resolve = done
    reject = fail
  })
  const controller = new AbortController()
  const signal = controller.signal
  let cached: BookmarkPreview | undefined
  const job: Job = {
    key,
    manual: refresh,
    promise,
    resolve,
    reject,
    controller,
    consumers: new Set(),
    keepAlive: false,
    run: async () => {
      checkCancelled(signal)
      let meta!: { description: string; imageUrl: string }
      let retryAfter: number | undefined
      try {
        meta = await getPreviewMeta(url, signal)
      } catch (error) {
        checkCancelled(signal)
        const rendered =
          renderedMeta && error instanceof PreviewResponseError && blockedPreviewStatus(error.status)
            ? await renderedMeta(url, signal).catch(() => null)
            : null
        checkCancelled(signal)
        if (rendered) {
          meta = rendered
        } else {
          if (refresh && source !== 'screenshot') throw error
          meta = { description: cached?.description || '', imageUrl: cached?.imageUrl || '' }
          if (!refresh) retryAfter = retryAt(error)
        }
      }
      checkCancelled(signal)
      let imageUri = ''
      if (source === 'screenshot' && refresh) {
        if (!capture) throw new Error('preview_capture_unavailable')
        imageUri = await capture(url)
      } else if (source === 'page-image' && meta.imageUrl && !retryAfter) {
        try {
          imageUri = await imageFetch(meta.imageUrl, signal)
        } catch (error) {
          checkCancelled(signal)
          if (refresh) throw error
          retryAfter = retryAt(error)
        }
      }
      checkCancelled(signal)
      // This load cannot take a screenshot, and one may have arrived from another device meanwhile.
      if (source === 'screenshot' && !imageUri) {
        const latest = await readPreview(key)
        if (latest?.imageUri) return latest
      }
      const owner = source === 'screenshot' && imageUri ? screenshotOwner?.() : undefined
      const preview: BookmarkPreview = {
        ...meta,
        imageUri: imageUri || (retryAfter ? cached?.imageUri || '' : ''),
        savedAt: Date.now(),
        ...(retryAfter ? { retryAfter } : {}),
        ...(owner ? { owner } : {}),
      }
      await writePreview(key, preview)
      checkCancelled(signal)
      const saved = await readPreview(key)
      if (!saved) throw new Error('preview_cache_failed')
      listeners.forEach((listener) => listener(key))
      if (source === 'screenshot' && refresh) screenshotCaptured?.()
      return saved
    },
  }
  pending.set(key, job)
  signal.addEventListener(
    'abort',
    () => {
      const queue = refresh ? manualQueue : automaticQueue
      const index = queue.indexOf(job)
      if (index !== -1) queue.splice(index, 1)
      reject(abortError())
    },
    { once: true },
  )
  void promise.then(
    () => {
      if (pending.get(key) === job) pending.delete(key)
    },
    () => {
      if (pending.get(key) === job) pending.delete(key)
      // A refresh superseded the tile's automatic request. Let it recover from
      // the preserved cache (or retry automatically) even if refresh failed.
      if (refresh && !signal.aborted) listeners.forEach((listener) => listener(key))
    },
  )
  void (async () => {
    cached = await readPreview(key)
    checkCancelled(signal)
    if (cached && !refresh && (!cached.retryAfter || cached.retryAfter > Date.now())) {
      resolve(cached)
      return
    }
    const queue = refresh ? manualQueue : automaticQueue
    queue.push(job)
    pump(refresh)
  })().catch(reject)
  return subscribe(job, options.signal)
}

/**
 * Saves a preview read from a page the user loaded in view, for sites that only
 * let a person through (captcha) or need a banner dismissed before a screenshot.
 */
export async function saveRenderedPreview(
  url: string,
  source: PreviewSource,
  page: { description: string; imageUrl: string; screenshotUri?: string },
) {
  const key = previewKey(url, source)
  let imageUri = source === 'screenshot' ? page.screenshotUri || '' : ''
  // A cover that cannot be downloaded never falls back to the screenshot, which may show a cookie
  // banner or a block page: the tile keeps its saved image, or shows its text alone.
  if (source === 'page-image' && page.imageUrl) imageUri = await imageFetch(page.imageUrl).catch(() => '')
  // Keep the image already saved when this page gives none or it fails to download.
  const cached = imageUri ? undefined : await readPreview(key)
  pending.get(key)?.controller.abort()
  const owner = source === 'screenshot' ? (imageUri ? screenshotOwner?.() : cached?.owner) : undefined
  await writePreview(key, {
    description: page.description || cached?.description || '',
    imageUrl: imageUri ? page.imageUrl : cached?.imageUrl || page.imageUrl,
    imageUri: imageUri || cached?.imageUri || '',
    savedAt: Date.now(),
    ...(owner ? { owner } : {}),
  })
  listeners.forEach((listener) => listener(key))
  if (source === 'screenshot' && imageUri) screenshotCaptured?.()
}

/**
 * Saves an image the user chose as this page's screenshot, for sites whose cover image cannot be
 * fetched and whose page cannot be captured well. It then stays, syncs and is replaced like a
 * capture: only a manual refresh takes a new screenshot over it.
 */
export async function saveCustomPreview(url: string, imageUri: string) {
  const key = previewKey(url, 'screenshot')
  pending.get(key)?.controller.abort()
  // A page never screenshotted yet still has its text from the cover image's record.
  const description =
    (await readPreview(key))?.description || (await readPreview(previewKey(url, 'page-image')))?.description || ''
  const owner = screenshotOwner?.()
  await writePreview(key, {
    description,
    imageUrl: '',
    imageUri,
    savedAt: Date.now(),
    ...(owner ? { owner } : {}),
  })
  listeners.forEach((listener) => listener(key))
  screenshotCaptured?.()
}

/**
 * Drops the screenshots saved here for these pages, keeping their text. For a change of account:
 * they are keyed by URL, so they would otherwise count as the new account's and upload to it.
 */
export async function forgetScreenshots(urls: string[]) {
  for (const url of new Set(urls)) {
    let key: string
    try {
      key = previewKey(url, 'screenshot')
    } catch {
      continue
    }
    const saved = await readPreview(key)
    if (!saved?.imageUri) continue
    pending.get(key)?.controller.abort()
    const { owner: _owner, ...kept } = saved
    await writePreview(key, { ...kept, imageUri: '', savedAt: 0 })
    shownPreviews.delete(key)
    listeners.forEach((listener) => listener(key))
  }
}

/** Hands the screenshots saved here for these pages to an account, for a device merged into it. */
export async function adoptScreenshots(urls: string[], owner: string) {
  for (const url of new Set(urls)) {
    let key: string
    try {
      key = previewKey(url, 'screenshot')
    } catch {
      continue
    }
    const saved = await readPreview(key)
    if (saved?.imageUri) await writePreview(key, { ...saved, owner })
  }
}

export async function getCachedBookmarkPreview(url: string, source: PreviewSource) {
  const saved = await readPreview(previewKey(url, source === 'none' ? 'page-image' : source))
  return source === 'none' && saved ? { ...saved, imageUrl: '', imageUri: '' } : saved
}

// What each row last showed. A row scrolled back into view mounts at its final height instead of
// growing once the cache is read, which shifted the list under the finger when scrolling up.
// Native only: there the image is a file uri, on web and desktop it is the image itself.
const shownPreviews = new Map<string, BookmarkPreview>()
export function rememberShownPreview(key: string, preview: BookmarkPreview) {
  shownPreviews.set(key, preview)
}
export function shownPreview(url: string, source: PreviewSource) {
  try {
    return shownPreviews.get(previewKey(url, source))
  } catch {
    return undefined
  }
}

/**
 * Reads the saved previews of these bookmarks into `shownPreviews`, so the first render of the
 * list already has them instead of showing text-only tiles until each file read returns. Stops
 * waiting after `timeoutMs`; reads still in flight keep filling the map.
 */
export async function warmShownPreviews(items: { url: string; source: PreviewSource }[], timeoutMs = 1000) {
  const reads = items.map(async ({ url, source }) => {
    try {
      const key = previewKey(url, source)
      const preview = await peekPreview(key)
      if (preview) shownPreviews.set(key, preview)
    } catch {}
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([Promise.all(reads), new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))])
  clearTimeout(timer)
}
