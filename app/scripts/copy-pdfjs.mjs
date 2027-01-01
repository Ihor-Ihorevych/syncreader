// pdf.js loads these by name while running, so they are served as they are.
import { cpSync, rmSync } from 'node:fs'
const from = 'node_modules/pdfjs-dist', to = 'public/pdfjs'
rmSync(to, { recursive: true, force: true })
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) cpSync(`${from}/${folder}`, `${to}/${folder}`, { recursive: true })
