import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: process.env.VITE_BASE ?? '/liveisstracker-streamlit/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeManifestIcons: false,
      manifest: {
        name: 'ISS Live Tracker',
        short_name: 'ISS Tracker',
        description:
          'Keyless 3D live International Space Station tracker with visible pass predictions.',
        theme_color: '#0b1020',
        background_color: '#0b1020',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            urlPattern: /\/textures\/earth-2048\.jpg$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'earth-texture',
              expiration: { maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            urlPattern: /^https:\/\/celestrak\.org\/NORAD\/elements\/gp\.php/,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'celestrak-tle',
              networkTimeoutSeconds: 5,
              expiration: { maxAgeSeconds: 60 * 60 * 2 },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: [
      {
        find: 'three/webgpu',
        replacement: fileURLToPath(new URL('./src/stubs/three-webgpu.ts', import.meta.url)),
      },
      {
        find: 'three/tsl',
        replacement: fileURLToPath(new URL('./src/stubs/three-tsl.ts', import.meta.url)),
      },
      {
        find: 'h3-js',
        replacement: fileURLToPath(new URL('./src/stubs/h3-js.ts', import.meta.url)),
      },
    ],
  },
});
