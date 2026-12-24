export const createShellCachePwaOptions = () => ({
  injectRegister: false as const,
  strategies: 'generateSW' as const,
  registerType: 'prompt' as const,
  manifest: {
    name: 'TDPM Console V2',
    short_name: 'TDPM Console V2',
    start_url: '/v2/',
    scope: '/v2/',
    display: 'standalone' as const,
    icons: [
      {
        src: '/v2/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      },
    ],
  },
  workbox: {
    skipWaiting: false,
    clientsClaim: false,
    cleanupOutdatedCaches: true,
    importScripts: ['shell-cache-activation.js'],
    globPatterns: [
      '**/*.html',
      '**/*.js',
      '**/*.css',
      '**/*.svg',
      '**/*.webmanifest',
    ],
    navigateFallback: '/v2/index.html',
    navigateFallbackDenylist: [/^\/v2\/api\//],
    runtimeCaching: [],
  },
});
