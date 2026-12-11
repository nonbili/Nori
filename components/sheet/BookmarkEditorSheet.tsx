import { previewSourceOverride } from '@/lib/bookmark-preview-types'
import { retainEditorPreview } from '@/lib/bookmark-preview'
import { useEffect, useRef, useState } from 'react'
import { useValue } from '@legendapp/state/react'
import { ActivityIndicator, Keyboard, Platform, ScrollView, Pressable, TextInput, View, useWindowDimensions } from 'react-native'
import { NoriText, NoriTextInput } from '@/components/common/NoriText'
import { useTranslation } from 'react-i18next'
import { BaseCenterModal } from '@/components/modal/BaseCenterModal'
import { useThemeColors } from '@/lib/theme'
import { bookmarks$ } from '@/states/bookmarks'
import { lists$ } from '@/states/lists'
import { settings$ } from '@/states/settings'
import { canLoadPagesForTitles } from '@/lib/rendered-titles'
import { ui$ } from '@/states/ui'
import { getMeta } from '@/lib/bookmark'
import { getTagsByUse, getVisibleLists, normalizeTags } from '@/lib/nori-data'
import MaterialIcons from '@react-native-vector-icons/material-icons'
import { showToast } from '@/lib/toast'
import { parseHttpUrl } from '@/lib/url'
import { Choice } from '@/components/bookmark/PreviewSettings'
import { BookmarkPreviewContent } from '@/components/bookmark/BookmarkPreviewContent'
import { loadBookmarkPreview, previewSource, saveCustomPreview } from '@/lib/bookmark-preview'
import { canPickPreviewImage, pickPreviewImage } from '@/lib/pick-image'
import { enrichSavedBookmark } from '@/lib/saved-bookmark-metadata'
import { autoSaveSocialPost } from '@/lib/social-post-autosave'
import { useSavedSocialPost } from '@/components/bookmark/SavedSocialPost'
import { saveSocialPostOrCapture } from '@/lib/social-post-save'
import { previewPageDriver } from '@/lib/preview-page'
import { TagSuggestionMenu } from '@/components/sheet/TagSuggestionMenu'

// React Native Web's Modal closes on an Escape keyup it hears on the document. Stop the one that
// ends an Escape the tag menu already took before it gets there, so it does not close the editor too.
const swallowEscapeKeyUp = () => {
  const swallow = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    document.removeEventListener('keyup', swallow, true)
  }
  document.addEventListener('keyup', swallow, true)
}

const getHostLabel = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

// The tag menu's height when there is room for it, and the least it opens below the input with.
const TAG_MENU_MAX_HEIGHT = 240
const TAG_MENU_GAP = 6
const TAG_MENU_MARGIN = 8
// A suggestion row: py-2.5 around a text-sm line.
const TAG_MENU_ROW_HEIGHT = 40

// Shared by every text field so they stay the same height.
const INPUT_CLASS = 'rounded-xl border border-line bg-surface px-4 py-3 text-content'

export const BookmarkEditorSheet: React.FC = () => {
  const { t, i18n } = useTranslation()
  const { height } = useWindowDimensions()
  const [keyboardHeight, setKeyboardHeight] = useState(0)
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (event) => setKeyboardHeight(event.endCoordinates.height))
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardHeight(0))
    return () => { show.remove(); hide.remove() }
  }, [])

  const themeColors = useThemeColors()
  const lists = useValue(lists$.lists)
  const editor = useValue(ui$.bookmarkEditor)
  // Hidden, though kept with its edits, while its page is open to capture a preview from: a modal
  // over this one is unreliable on Android and the web.
  // Observed directly rather than through a selector: the extension and desktop alias useValue to
  // extension/lib/legend-react.ts, which only takes observables.
  const capturingPreview = useValue(ui$.previewPage)?.fromEditor === true
  // Hidden the same way while a post's page is open to save it from.
  const capturingPost = useValue(ui$.socialCapture) != null
  const capturing = capturingPreview || capturingPost
  const visibleLists = getVisibleLists(lists)
  const [metadataLoading, setMetadataLoading] = useState(false)
  const [tagInput, setTagInput] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const defaultImageSource = useValue(settings$.previewImageSource)
  const previewMode = useValue(settings$.bookmarkView) === 'preview'
  // A saved post takes the preview image's place on the card, so its image settings would change nothing.
  const savedPost = useSavedSocialPost(previewMode ? editor?.url ?? '' : '')
  // Which bookmark's refresh is running: the sheet stays mounted, so another bookmark may be open by
  // the time it ends.
  const [refreshing, setRefreshing] = useState<string | null>(null)
  const refreshKey = editor ? `${editor.id ?? ''}\n${editor.url}` : null
  const activeKey = useRef(refreshKey)
  activeKey.current = refreshKey
  const refreshingPost = refreshing !== null && refreshing === refreshKey
  const refreshPost = (url: string) => {
    const key = refreshKey
    if (key === null) return
    setRefreshing(key)
    void saveSocialPostOrCapture(url, t, { refresh: true, isCurrent: () => activeKey.current === key })
      .finally(() => setRefreshing((value) => (value === key ? null : value)))
  }
  useEffect(() => {
    if (editor?.url) return retainEditorPreview(editor.url)
  }, [editor?.url])
  useEffect(() => { setPreviewError('') }, [editor?.id, editor?.url])
  // Folded at first, as most bookmarks never need their image changed, then left as it was last
  // set: someone who edits images on every bookmark should not have to unfold it each time.
  const previewOpen = useValue(settings$.editorPreviewOpen)
  const setPreviewOpen = (open: boolean) => settings$.editorPreviewOpen.set(open)
  // The sheet stays mounted while closed, so a half-typed tag would carry into the next bookmark.
  const editorOpen = editor != null
  useEffect(() => { setTagInput('') }, [editor?.id, editorOpen])
  const bookmarks = useValue(bookmarks$.bookmarks)
  const editorTags = editor?.tags ?? []
  // Suggested in a menu that only opens with the input focused, so they never read as tags already
  // on the bookmark. An empty input lists the tags in use, most used first, to pick one without
  // recalling its name.
  const tagQuery = tagInput.trim().toLowerCase()
  const tagSuggestions = getTagsByUse(bookmarks).filter((tag) => {
    if (editorTags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      return false
    }
    return tag.toLowerCase().includes(tagQuery)
  })
  const [tagInputFocused, setTagInputFocused] = useState(false)
  // Closing the sheet unmounts a focused input without a blur, which would leave the menu open
  // over the next bookmark before its tag input is ever tapped.
  useEffect(() => { setTagInputFocused(false) }, [editor?.id, editorOpen])
  // Escape closes the menu until something is typed or the input is focused again.
  const [tagMenuDismissed, setTagMenuDismissed] = useState(false)
  // Nothing is highlighted while the input is empty, so an empty submit still leaves the input.
  const [highlightedTag, setHighlightedTag] = useState(-1)
  useEffect(() => { setHighlightedTag(tagQuery ? 0 : -1) }, [tagQuery])
  const showTagSuggestions = tagInputFocused && !tagMenuDismissed && tagSuggestions.length > 0
  // The tag input's place within the sheet content. Measured rather than summed from onLayout y values, which
  // react-native-web only reports on resize, so they go stale when the preview above loads and pushes the input down.
  const [tagInputFrame, setTagInputFrame] = useState({ top: 0, height: 0 })
  const sheetContentRef = useRef<React.ComponentRef<typeof View>>(null)
  const [sheetContentHeight, setSheetContentHeight] = useState(0)
  // The part of the sheet content in view, which the keyboard and scrolling both change.
  const [sheetScrollY, setSheetScrollY] = useState(0)
  const [sheetViewportHeight, setSheetViewportHeight] = useState(0)
  // The menu is laid out against the whole sheet content, as Android drops touches on a child drawn
  // outside its parent's bounds, and kept to the part of it in view. It opens below the input when
  // its rows fit there, so a short list never covers the preview above, else on whichever side has
  // more room, and scrolls when it is cut short.
  const tagInputBottom = tagInputFrame.top + tagInputFrame.height
  const roomAboveTagInput = tagInputFrame.top - Math.max(0, sheetScrollY) - TAG_MENU_GAP - TAG_MENU_MARGIN
  const roomBelowTagInput = Math.min(sheetContentHeight, sheetScrollY + sheetViewportHeight) - tagInputBottom - TAG_MENU_GAP - TAG_MENU_MARGIN
  const tagMenuHeight = Math.min(TAG_MENU_MAX_HEIGHT, tagSuggestions.length * TAG_MENU_ROW_HEIGHT)
  const tagMenuBelow = roomBelowTagInput >= tagMenuHeight || roomBelowTagInput >= roomAboveTagInput
  const tagMenuMaxHeight = Math.min(TAG_MENU_MAX_HEIGHT, Math.max(0, tagMenuBelow ? roomBelowTagInput : roomAboveTagInput))
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (blurTimerRef.current) clearTimeout(blurTimerRef.current) }, [])

  const addTag = (raw: string) => {
    const tag = raw.trim()
    if (!editor || !tag) {
      return
    }
    if (editor.tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      return
    }
    ui$.bookmarkEditor.set({ ...editor, tags: [...editor.tags, tag] })
  }

  // Commit tokens as they are separated by comma or whitespace; keep any trailing partial.
  const onChangeTagInput = (value: string) => {
    setTagMenuDismissed(false)
    if (/[,\s]/.test(value)) {
      const parts = value.split(/[,\s]+/)
      const remainder = parts.pop() ?? ''
      parts.forEach(addTag)
      setTagInput(remainder)
    } else {
      setTagInput(value)
    }
  }

  const tagInputRef = useRef<React.ComponentRef<typeof TextInput>>(null)
  const measureTagInput = () => {
    if (sheetContentRef.current) {
      tagInputRef.current?.measureLayout(sheetContentRef.current, (_x, top, _width, height) => setTagInputFrame({ top, height }))
    }
  }
  const commitTagInput = () => {
    // The input stays focused after a submit so several tags can go in a row; an empty submit
    // is the way out of it.
    if (!tagInput.trim() && !(showTagSuggestions && tagSuggestions[highlightedTag])) {
      tagInputRef.current?.blur()
      return
    }
    addTag(showTagSuggestions ? tagSuggestions[highlightedTag] ?? tagInput : tagInput)
    setTagInput('')
    // The input may already have been empty, which leaves the query as it was.
    setHighlightedTag(-1)
  }

  const pickTagSuggestion = (tag: string) => {
    addTag(tag)
    setTagInput('')
    setHighlightedTag(-1)
  }

  const onTagInputKeyPress = (key: string, preventDefault: () => void) => {
    if (!showTagSuggestions) return
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      preventDefault()
      const step = key === 'ArrowDown' ? 1 : -1
      setHighlightedTag((index) => index < 0
        ? (step > 0 ? 0 : tagSuggestions.length - 1)
        : (index + step + tagSuggestions.length) % tagSuggestions.length)
    } else if (key === 'Escape') {
      if (Platform.OS === 'web') swallowEscapeKeyUp()
      setTagInput('')
      setTagMenuDismissed(true)
    }
  }

  const removeTag = (tag: string) => {
    if (!editor) {
      return
    }
    ui$.bookmarkEditor.set({ ...editor, tags: editor.tags.filter((item) => item !== tag) })
  }

  const listScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const listItemXRef = useRef<Record<string, number>>({})
  const didInitialScrollRef = useRef(false)
  const activeEditorKeyRef = useRef('')

  const scrollToActiveList = (animated: boolean) => {
    if (!editor?.listId) {
      return
    }
    const x = listItemXRef.current[editor.listId]
    if (typeof x !== 'number') {
      return
    }
    listScrollRef.current?.scrollTo({ x: Math.max(x - 24, 0), animated })
  }

  const activeEditorKey = editor ? `${editor.id || 'new'}:${editor.listId}` : ''
  if (activeEditorKeyRef.current !== activeEditorKey) {
    activeEditorKeyRef.current = activeEditorKey
    didInitialScrollRef.current = false
  }

  if (!editor || capturing) {
    return null
  }

  const saveBookmark = async () => {
    let url: URL
    try {
      url = parseHttpUrl(editor.url)
    } catch {
      showToast(t('bookmarks.invalidUrl'))
      return
    }

    let title = editor.title.trim()
    let icon = editor.icon.trim()
    const resolveAfterSaving = !title && canLoadPagesForTitles() && settings$.loadPagesForTitles.peek()

    if (!title && !resolveAfterSaving) {
      setMetadataLoading(true)
      const meta = await getMeta(url.toString())
      setMetadataLoading(false)
      title = meta.title || getHostLabel(url.toString())
      icon = meta.icon || ''
    }
    title ||= getHostLabel(url.toString())

    const payload = {
      listId: editor.listId,
      url: url.toString(),
      title,
      icon,
      ...(editor.previewSource ? { previewSource: previewSourceOverride(editor.previewSource) ?? ('default' as const) } : {}),
      // Keep a tag still sitting in the input, which only becomes a chip on submit or a separator.
      tags: normalizeTags([...editor.tags, tagInput]),
      note: editor.note,
    }

    let savedId: string | null = editor.id || null
    if (editor.id) {
      bookmarks$.update(editor.id, payload)
      showToast(t('bookmarks.updated'))
    } else {
      savedId = bookmarks$.add(payload)
      showToast(t('bookmarks.saved'))
    }

    settings$.setLastSelectedListId(payload.listId)
    ui$.bookmarkEditor.set(null)
    if (resolveAfterSaving && savedId) void enrichSavedBookmark(savedId)
    if (!editor.id && savedId) autoSaveSocialPost(savedId)
  }

  const refreshPreview = async () => {
    setPreviewLoading(true)
    setPreviewError('')
    try {
      const url = parseHttpUrl(editor.url).href
      await loadBookmarkPreview(url, previewSource(editor.previewSource, defaultImageSource), true)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('preview_open_bookmarked_page')) setPreviewError(t('preview.openPage'))
      else if (message.includes('install Chrome')) setPreviewError(t('preview.browserMissing'))
      else {
        // The generic text cannot tell failures apart; keep the reason so a report can be acted on.
        const generic = t(previewSource(editor.previewSource, defaultImageSource) === 'screenshot' ? 'preview.screenshotFailed' : 'preview.refreshFailed')
        setPreviewError(message ? `${generic}\n${message}` : generic)
      }
    } finally { setPreviewLoading(false) }
  }

  // An image of the user's own, for a site whose cover cannot be fetched or captured well. It is saved
  // as the page's screenshot, so the bookmark switches to that source unless it already shows it.
  const chooseImage = async () => {
    let url: string
    try {
      url = parseHttpUrl(editor.url).href
    } catch {
      setPreviewError(t('bookmarks.invalidUrl'))
      return
    }
    setPreviewError('')
    let imageUri: string | undefined
    try {
      // Busy until the image is saved, through the shrink: Save then waits for the source switch below.
      imageUri = await pickPreviewImage(() => setPreviewLoading(true))
      if (!imageUri) return
      await saveCustomPreview(url, imageUri)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setPreviewError(message ? `${t('preview.chooseImageFailed')}\n${message}` : t('preview.chooseImageFailed'))
      return
    } finally {
      setPreviewLoading(false)
    }
    // The sheet stays mounted: apply the switch to whichever edit of this page is open now.
    const current = ui$.bookmarkEditor.peek()
    if (current && current.url === editor.url && previewSource(current.previewSource, defaultImageSource) !== 'screenshot') {
      ui$.bookmarkEditor.set({ ...current, previewSource: 'screenshot' })
    }
  }

  // The page in view, to dismiss a banner or get past a captcha that the refresh above captures as is.
  const canCapturePage = Platform.OS !== 'web' || previewPageDriver() != null
  const capturePage = () => {
    let url: string
    try {
      url = parseHttpUrl(editor.url).href
    } catch {
      setPreviewError(t('bookmarks.invalidUrl'))
      return
    }
    setPreviewError('')
    ui$.previewPage.set({ id: editor.id ?? '', url, previewSource: editor.previewSource, fromEditor: true })
  }

  const onClose = () => ui$.bookmarkEditor.set(null)

  return (
    <BaseCenterModal onClose={onClose}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ maxHeight: Math.max(220, height - keyboardHeight - 120) }}
        onLayout={(event) => setSheetViewportHeight(event.nativeEvent.layout.height)}
        onScroll={(event) => setSheetScrollY(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}
      >
      <View
        ref={sheetContentRef}
        className="gap-5 p-6"
        onLayout={(event) => {
          setSheetContentHeight(event.nativeEvent.layout.height)
          measureTagInput()
        }}
      >
        <NoriText className="text-xl font-semibold text-content">
          {editor.id ? t('bookmarks.edit') : t('bookmarks.add')}
        </NoriText>
        <View className="gap-3">
          <NoriTextInput
            autoFocus={!editor.id}
            value={editor.url}
            onChangeText={(value) => ui$.bookmarkEditor.set({ ...editor, url: value })}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder={t('bookmarks.url')}
            placeholderTextColor={themeColors.contentSubtle}
            className={INPUT_CLASS}
          />
          <NoriTextInput
            value={editor.title}
            onChangeText={(value) => ui$.bookmarkEditor.set({ ...editor, title: value })}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={t('bookmarks.titleOptional')}
            placeholderTextColor={themeColors.contentSubtle}
            className={INPUT_CLASS}
          />
        </View>
        {previewMode && savedPost ? <View className="min-h-[36px] flex-row items-center gap-2">
          <NoriText className="flex-1 text-xs font-medium uppercase tracking-[0.12em] text-content-subtle">{t('socialPost.savedPost')}</NoriText>
          <NoriText numberOfLines={1} className="shrink text-sm text-content-muted">
            {t('socialPost.savedOn', { date: new Date(savedPost.savedAt).toLocaleDateString(i18n.language.replace('_', '-'), { year: 'numeric', month: 'short', day: 'numeric' }) })}
          </NoriText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('socialPost.refresh')}
            disabled={refreshingPost}
            onPress={() => refreshPost(editor.url)}
            className="min-h-[32px] flex-row items-center gap-1 rounded-full bg-muted px-3 active:bg-muted-strong"
            style={{ opacity: refreshingPost ? 0.5 : 1 }}
          >
            {refreshingPost ? <ActivityIndicator size="small" color={themeColors.contentMuted} /> : <MaterialIcons name="refresh" size={16} color={themeColors.contentMuted} />}
            <NoriText className="text-sm font-medium text-content-secondary">{t('socialPost.refresh')}</NoriText>
          </Pressable>
        </View> : previewMode ? <View className="gap-3">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: previewOpen }}
            onPress={() => setPreviewOpen(!previewOpen)}
            className="-mx-2 min-h-[36px] flex-row items-center gap-2 rounded-xl px-2 active:bg-muted"
          >
            <NoriText className="flex-1 text-xs font-medium uppercase tracking-[0.12em] text-content-subtle">{t('preview.imageSource')}</NoriText>
            {/* Says what the default stands for, as it may be any of the three. */}
            <NoriText numberOfLines={1} className="shrink text-sm text-content-muted">
              {editor.previewSource && editor.previewSource !== 'default'
                ? t(`preview.${editor.previewSource}`)
                : `${t('preview.default')} · ${t(`preview.${defaultImageSource}`)}`}
            </NoriText>
            <MaterialIcons name={previewOpen ? 'expand-less' : 'expand-more'} size={20} color={themeColors.contentMuted} />
          </Pressable>
          {previewOpen ? <>
            {/* Two even rows rather than wrapped pills, which leave the last choice alone on a line. */}
            <View className="gap-2">
              {([['default', 'page-image'], ['screenshot', 'none']] as const).map((row) => <View key={row[0]} className="flex-row gap-2">
                {row.map((source) => <Choice
                  key={source}
                  label={t(`preview.${source}`)}
                  active={(editor.previewSource ?? 'default') === source}
                  tinted
                  grow
                  onPress={() => { setPreviewError(''); ui$.bookmarkEditor.set({ ...editor, previewSource: source }) }}
                />)}
              </View>)}
            </View>
            {/^https?:\/\//i.test(editor.url) ? <View className="flex-row items-center gap-2">
              <View className="min-w-0 flex-1 flex-row overflow-hidden rounded-2xl bg-surface">
                <BookmarkPreviewContent
                  cachedOnly
                  bookmark={{ ...editor, json: { previewSource: editor.previewSource } }}
                  emptyImage={<View className="flex-1 items-center justify-center bg-muted">
                    {previewLoading
                      ? <ActivityIndicator color={themeColors.contentMuted} />
                      : <MaterialIcons name="image-not-supported" size={24} color={themeColors.contentSubtle} />}
                  </View>}
                />
              </View>
              {/* Beside the image and clear of the text fields, which a stylus tap near them opens instead. */}
              <View className="w-16 gap-1">
                <PreviewAction
                  icon="refresh"
                  label={t('preview.refreshAction')}
                  accessibilityLabel={t('preview.refresh')}
                  disabled={previewLoading || previewSource(editor.previewSource, defaultImageSource) === 'none'}
                  onPress={() => void refreshPreview()}
                />
                {canCapturePage ? <PreviewAction
                  icon="preview"
                  label={t('preview.capture')}
                  accessibilityLabel={t('preview.capturePreview')}
                  disabled={previewLoading}
                  onPress={capturePage}
                /> : null}
              </View>
            </View> : null}
            {/^https?:\/\//i.test(editor.url) && canPickPreviewImage() ? <Pressable
              accessibilityRole="button"
              disabled={previewLoading}
              onPress={() => void chooseImage()}
              className="-mx-2 min-h-[36px] flex-row items-center gap-2 rounded-xl px-2 active:bg-muted"
              style={{ opacity: previewLoading ? 0.4 : 1 }}
            >
              <MaterialIcons name="add-photo-alternate" size={18} color={themeColors.contentSecondary} />
              <NoriText className="flex-1 text-sm text-content-secondary">{t('preview.chooseImage')}</NoriText>
            </Pressable> : null}
            {previewError ? <NoriText accessibilityRole="alert" className="text-xs text-content-muted">{previewError}</NoriText> : null}
          </> : null}
        </View> : null}
        <View className="gap-2">
          {editor.tags.length > 0 && (
            <View className="flex-row flex-wrap gap-2">
              {editor.tags.map((tag) => (
                <View key={tag} className="min-h-[32px] flex-row items-center rounded-full bg-muted pl-3">
                  <NoriText className="text-sm font-medium text-content-secondary">{tag}</NoriText>
                  <Pressable
                    onPress={() => removeTag(tag)}
                    accessibilityRole="button"
                    accessibilityLabel={t('bookmarks.removeTag', { tag })}
                    className="min-h-[32px] min-w-[32px] items-center justify-center rounded-full active:bg-muted-strong"
                  >
                    <MaterialIcons name="close" size={14} color={themeColors.contentMuted} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}
          <NoriTextInput
            ref={tagInputRef}
            value={tagInput}
            onLayout={measureTagInput}
            onChangeText={onChangeTagInput}
            onSubmitEditing={commitTagInput}
            onKeyPress={(event) => onTagInputKeyPress(event.nativeEvent.key, () => event.preventDefault())}
            onFocus={() => {
              if (blurTimerRef.current) clearTimeout(blurTimerRef.current)
              measureTagInput()
              setTagMenuDismissed(false)
              setTagInputFocused(true)
            }}
            // A tap can blur the input before the menu row sees it, so hide a moment later. (The mouse no longer does.)
            onBlur={() => { blurTimerRef.current = setTimeout(() => setTagInputFocused(false), 150) }}
            blurOnSubmit={false}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={t('bookmarks.addTag')}
            placeholderTextColor={themeColors.contentSubtle}
            className={INPUT_CLASS}
          />
        </View>
        <NoriTextInput
          value={editor.note}
          onChangeText={(value) => ui$.bookmarkEditor.set({ ...editor, note: value })}
          multiline
          textAlignVertical="top"
          placeholder={t('bookmarks.addNote')}
          placeholderTextColor={themeColors.contentSubtle}
          className={`min-h-[88px] ${INPUT_CLASS}`}
        />
        <ScrollView
          ref={listScrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="gap-3"
          onContentSizeChange={() => {
            if (didInitialScrollRef.current) {
              return
            }
            requestAnimationFrame(() => {
              scrollToActiveList(false)
              didInitialScrollRef.current = true
            })
          }}
        >
          {visibleLists.map((list) => {
            const isActive = list.id === editor.listId
            return (
              <Pressable
                key={list.id}
                onPress={() => ui$.bookmarkEditor.set({ ...editor, listId: list.id })}
                className={`min-h-[32px] items-center justify-center rounded-full border px-4 py-1.5 ${
                  isActive ? 'border-accent-500 bg-accent-100/70 dark:bg-accent-950/30' : 'border-line bg-surface'
                }`}
                onLayout={(event) => {
                  listItemXRef.current[list.id] = event.nativeEvent.layout.x
                }}
              >
                <NoriText
                  className="text-sm font-medium"
                  style={{ color: isActive ? themeColors.accent : themeColors.contentMuted }}
                >
                  {list.name}
                </NoriText>
              </Pressable>
            )
          })}
        </ScrollView>
        <View className="flex-row justify-end gap-3">
          <Pressable onPress={onClose} className="rounded-full px-5 py-3 bg-muted active:bg-muted-strong">
            <NoriText className="text-content">{t('bookmarks.cancel')}</NoriText>
          </Pressable>
          <Pressable disabled={metadataLoading || previewLoading} onPress={() => void saveBookmark()} className="rounded-full px-5 py-3 bg-accent-fill active:bg-accent-fill-pressed">
            <NoriText className="font-medium text-accent-on">{metadataLoading ? t('bookmarks.saving') : t('bookmarks.save')}</NoriText>
          </Pressable>
        </View>
        {showTagSuggestions && sheetContentHeight > 0 && tagMenuMaxHeight > 0 ? (
          <TagSuggestionMenu
            suggestions={tagSuggestions}
            query={tagQuery}
            highlighted={highlightedTag}
            onPick={pickTagSuggestion}
            maxHeight={tagMenuMaxHeight}
            style={{
              position: 'absolute',
              left: 24,
              right: 24,
              ...(tagMenuBelow
                ? { top: tagInputBottom + TAG_MENU_GAP }
                : { bottom: sheetContentHeight - tagInputFrame.top + TAG_MENU_GAP }),
            }}
          />
        ) : null}
      </View>
      </ScrollView>
    </BaseCenterModal>
  )
}

// An icon with a caption, as an icon alone does not say what of the preview it acts on.
function PreviewAction({ icon, label, accessibilityLabel, disabled, onPress }: {
  icon: 'refresh' | 'preview'
  label: string
  accessibilityLabel: string
  disabled: boolean
  onPress: () => void
}) {
  const themeColors = useThemeColors()
  return (
    <Pressable
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className="items-center gap-1 rounded-xl py-1.5 active:bg-muted"
      style={{ opacity: disabled ? 0.4 : 1 }}
    >
      <View className="h-8 w-8 items-center justify-center rounded-full bg-muted">
        <MaterialIcons name={icon} size={18} color={themeColors.contentSecondary} />
      </View>
      <NoriText numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} className="text-[11px] text-content-muted">
        {label}
      </NoriText>
    </Pressable>
  )
}
