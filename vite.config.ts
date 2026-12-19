import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    // Saves the whole app on the first visit, so it opens in airplane mode.
    VitePWA({
      // A new version waits until the app is closed. Reloading by itself could drop a sale.
      registerType: 'prompt',
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png,woff2}'], maximumFileSizeToCacheInBytes: 5_000_000 },
      manifest: {
        name: 'Notch',
        short_name: 'Notch',
        description: 'Pay with no internet. Settle on Stellar later.',
        theme_color: '#1d2747',
        background_color: '#cfe0ea',
        display: 'standalone',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
    }),
  ],
})
