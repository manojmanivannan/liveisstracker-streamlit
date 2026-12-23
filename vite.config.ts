import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: process.env.VITE_BASE ?? '/liveisstracker-streamlit/',
  plugins: [react()],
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
