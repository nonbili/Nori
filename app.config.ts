import 'ts-node/register'

import { ExpoConfig } from 'expo/config'
import { version, versionCode, buildNumber } from './package.json'

module.exports = ({ config }: { config: ExpoConfig }) => {
  return {
    name: 'Nori',
    slug: 'nori',
    version,
    icon: './assets/images/icon.png',
    scheme: 'nori',
    userInterfaceStyle: 'automatic',
    newArchEnabled: true,
    ios: {
      supportsTablet: true,
      bundleIdentifier: 'jp.nonbili.nori',
      buildNumber,
      appleTeamId: process.env.APP_STORE_DEVELOPMENT_TEAM || 'NXW8RMPV8L',
    },
    android: {
      versionCode,
      launchMode: 'standard',
      adaptiveIcon: {
        foregroundImage: './assets/images/adaptive-icon.png',
        monochromeImage: './assets/images/monochrome-icon.png',
        backgroundColor: '#ffffff',
      },
      predictiveBackGestureEnabled: false,
      package: 'jp.nonbili.nori',
      // expo-media-library only saves shared images to the gallery, which needs no read access.
      blockedPermissions: [
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
        'android.permission.READ_MEDIA_AUDIO',
        'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
        // expo-image-picker's camera and microphone, which only picking from the library never uses.
        'android.permission.CAMERA',
        'android.permission.RECORD_AUDIO',
      ],
    },
    plugins: [
      [
        'expo-build-properties',
        {
          android: {
            usesCleartextTraffic: false,
            // R8 full mode: shrinks and obfuscates the release build, which Play
            // Console's app optimization report checks for.
            enableMinifyInReleaseBuilds: true,
            enableShrinkResourcesInReleaseBuilds: true,
          },
          ios: {
            deploymentTarget: '17.0',
            // Keep Expo modules and core ABI-compatible instead of mixing prebuilt binaries.
            usePrecompiledModules: false,
          },
        },
      ],
      'expo-router',
      'expo-image',
      [
        'expo-splash-screen',
        {
          image: './assets/images/splash-icon.png',
          imageWidth: 200,
          resizeMode: 'contain',
          backgroundColor: '#0c0a09',
        },
      ],
      [
        'expo-localization',
        {
          supportedLocales: [
            'ar',
            'de',
            'el',
            'en',
            'es',
            'et',
            'fr',
            'hu',
            'id',
            'it',
            'ja',
            'ko',
            'lv',
            'pl',
            'pt',
            'pt-BR',
            'ru',
            'sv',
            'tr',
            'uk',
            'vi',
            'zh-Hans',
            'zh-Hant',
          ],
        },
      ],
      './plugins/withAndroidPlugin.ts',
      'expo-web-browser',
      'expo-font',
      'expo-status-bar',
      [
        'expo-media-library',
        {
          photosPermission: false,
          savePhotosPermission: 'Allow $(PRODUCT_NAME) to save shared images to your photos.',
          granularPermissions: [],
        },
      ],
      [
        // Only picks a bookmark's preview image through the system photo picker, which needs no
        // permission. The strings are never shown, but App Store checks want them for the camera and
        // library code the module links; Android blocks the camera and microphone above.
        'expo-image-picker',
        {
          photosPermission: 'Allow $(PRODUCT_NAME) to use a photo you choose as a bookmark preview.',
          cameraPermission: '$(PRODUCT_NAME) does not use the camera.',
          microphonePermission: '$(PRODUCT_NAME) does not use the microphone.',
        },
      ],
      [
        'expo-sharing',
        {
          ios: {
            enabled: true,
            extensionBundleIdentifier: 'jp.nonbili.nori.ShareExtension',
            appGroupId: 'group.jp.nonbili.nori',
            activationRule: {
              supportsText: true,
              // Browsers can share many tabs at once; accept them all instead of the first.
              supportsWebUrlWithMaxCount: 50,
              supportsWebPageWithMaxCount: 50,
              supportsFileWithMaxCount: 1,
            },
          },
          // Android shares are handled by ./plugins/withAndroidPlugin.ts, which routes them
          // to the native QuickShareReceiverActivity.
          android: {
            enabled: false,
          },
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
    },
  }
}
