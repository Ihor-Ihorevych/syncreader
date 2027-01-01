import { defineConfig } from 'vite'

export default defineConfig({
  // Inlined fonts would be blocked inside book pages.
  build: { target: 'es2023', assetsInlineLimit: 0, chunkSizeWarningLimit: 1000 },
  server: { port: 1420, strictPort: true },
  clearScreen: false,
})
