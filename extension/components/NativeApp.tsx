import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { colorScheme } from 'nativewind'
import { applyAccentToDocument, normalizeAccent } from 'nori-root/lib/accent'
import { normalizeFontScale, normalizeFontFamily } from 'nori-root/lib/typography'
import { setDynamicLoadingEnabled } from '@react-native-vector-icons/common'
import { browser } from 'wxt/browser'
import { useTranslation } from 'react-i18next'
import i18n from 'i18next'
import { useValue } from '@legendapp/state/react'
import { settings$ } from 'nori-root/states/settings'
import { setUrlOpener } from 'nori-root/lib/open-url'
import { NoriHome } from 'nori-root/components/home/NoriHome'
import { ActionSnackbar } from 'nori-root/components/common/ActionSnackbar'
import { PreviewPageSheet } from 'nori-root/components/sheet/PreviewPageSheet'
import { AppProvider } from './AppContext'
import { SettingsSheet } from './parts/SettingsSheet'
import { useSnapshot } from './useSnapshot'
import { useSharedStateBridge } from './useSharedStateBridge'
import { installPreviewCapture } from '../lib/preview-capture'
import { request } from '../lib/client'
import { setScreenshotCaptured, setScreenshotOwner } from 'nori-root/lib/bookmark-preview'
import { setPreviewImagePicking } from 'nori-root/lib/pick-image'
import { auth$ } from 'nori-root/states/auth'
import { setSocialPostSaved } from 'nori-root/lib/saved-social-post'
import { systemLanguage } from '../lib/language'
import { installSocialPageFetch } from '../lib/social-page-fetch'
import './native-fonts.css'
import './nativewind-interop'

setDynamicLoadingEnabled(false)
installPreviewCapture()
installSocialPageFetch()
setScreenshotCaptured(() => void request({ type: 'sync-screenshots' }).catch(() => undefined))
setScreenshotOwner(() => auth$.userId.peek())
setSocialPostSaved(() => void request({ type: 'sync-social-posts' }).catch(() => undefined))
setUrlOpener((url) => browser.tabs.create({ url }))

function ReadyApp({
  state,
  mode,
}: {
  state: ReturnType<typeof useSnapshot> & { snapshot: NonNullable<ReturnType<typeof useSnapshot>['snapshot']> }
  mode: 'popup' | 'tab'
}) {
  const { t } = useTranslation()
  const [activeTab, setActiveTab] = useState<{ url?: string; title?: string; icon?: string }>({})
  const [settingsOpen, setSettingsOpen] = useState(false)
  useSharedStateBridge(state.snapshot, state.refresh, state.setError)

  useEffect(() => {
    if (mode !== 'popup') return

    void browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (!/^https?:/i.test(tab?.url || '')) return
      setActiveTab({ url: tab?.url, title: tab?.title, icon: tab?.favIconUrl })
    })
  }, [mode])

  useEffect(() => {
    const language = state.snapshot.preferences.language || systemLanguage()
    document.documentElement.lang = language.replace('_', '-')
    if (i18n.language !== language) {
      void i18n.changeLanguage(language)
    }
  }, [state.snapshot.preferences.language])

  // Tracked in state rather than read where it is needed: the accent's fill
  // flips with the scheme, so a system-scheme change has to re-apply it and
  // not only re-toggle the class.
  const [isDark, setIsDark] = useState(false)
  useEffect(() => {
    const theme = state.snapshot.preferences.theme
    colorScheme.set(theme === 'amoled' ? 'dark' : theme)
    const systemDark = matchMedia('(prefers-color-scheme: dark)')
    const resolve = () => setIsDark(theme === 'amoled' || theme === 'dark' || (theme === 'system' && systemDark.matches))
    resolve()
    if (theme !== 'system') return
    systemDark.addEventListener('change', resolve)
    return () => systemDark.removeEventListener('change', resolve)
  }, [state.snapshot.preferences.theme])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark)
  }, [isDark])

  // Read from the shared store, which the bridge keeps in step with the stored
  // preference, so the colour follows the picker while it is being dragged
  // instead of waiting for each write to round-trip.
  const accent = normalizeAccent(useValue(settings$.accent))

  // On the root element rather than a React subtree so the plain-DOM parts of
  // the popup (app.css) and the react-native-web tree both inherit them.
  useEffect(() => {
    applyAccentToDocument(accent, isDark ? 'dark' : 'light', state.snapshot.preferences.theme === 'amoled')
  }, [accent, state.snapshot.preferences.theme, isDark])

  useEffect(() => {
    document.documentElement.style.setProperty('--nori-font-scale', String(normalizeFontScale(state.snapshot.preferences.fontScale)))
    const family = normalizeFontFamily(state.snapshot.preferences.fontFamily)
    document.documentElement.style.fontFamily = family === 'system' ? '' : family
  }, [state.snapshot.preferences.fontScale, state.snapshot.preferences.fontFamily])

  return (
    <AppProvider value={state}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <NoriHome
            newBookmarkDefaults={activeTab}
            onOpenSettings={() => setSettingsOpen(true)}
            settingsSheet={settingsOpen ? <SettingsSheet onClose={() => setSettingsOpen(false)} /> : null}
            menuItems={
              mode === 'popup'
                ? [
                    {
                      label: t('settings.openInTab'),
                      icon: 'open-in-new',
                      handler: () => {
                        void browser.tabs.create({ url: browser.runtime.getURL('/tab.html') })
                        window.close()
                      },
                    },
                  ]
                : undefined
            }
          />
          <ActionSnackbar />
          <PreviewPageSheet />
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </AppProvider>
  )
}

export function NativeApp({ mode }: { mode: 'popup' | 'tab' }) {
  setPreviewImagePicking(!(mode === 'popup' && import.meta.env.FIREFOX))
  const state = useSnapshot()
  if (!state.snapshot) {
    return <View className="flex-1 bg-canvas" />
  }
  return <ReadyApp state={{ ...state, snapshot: state.snapshot }} mode={mode} />
}
