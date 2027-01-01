import { defineConfig } from 'vite'
import { version } from './package.json'

export default defineConfig(({ mode }) => ({
  // Inlined fonts would be blocked inside book pages.
  build: { target: 'es2023', assetsInlineLimit: 0, outDir: mode === 'web' ? 'dist-web' : 'dist', chunkSizeWarningLimit: 1000 },
  server: { port: 1420, strictPort: true },
  clearScreen: false,
  define: { __VERSION__: JSON.stringify(version) },
}))
