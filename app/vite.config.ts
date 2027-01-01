import { defineConfig } from 'vite'
import { version } from './package.json'

export default defineConfig({
  // Inlined fonts would be blocked inside book pages.
  build: { target: 'es2023', assetsInlineLimit: 0, chunkSizeWarningLimit: 1000 },
  server: { port: 1420, strictPort: true },
  clearScreen: false,
  define: { __VERSION__: JSON.stringify(version) },
})
