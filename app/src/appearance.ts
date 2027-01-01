import literata from '@fontsource-variable/literata/index.css?raw'
import literataItalic from '@fontsource-variable/literata/wght-italic.css?raw'
import golos from '@fontsource-variable/golos-text/index.css?raw'
import sans from '@fontsource-variable/source-sans-3/index.css?raw'
import sansItalic from '@fontsource-variable/source-sans-3/wght-italic.css?raw'
import serif from '@fontsource/pt-serif/400.css?raw'
import serifItalic from '@fontsource/pt-serif/400-italic.css?raw'
import serifBold from '@fontsource/pt-serif/700.css?raw'
import serifBoldItalic from '@fontsource/pt-serif/700-italic.css?raw'

export interface Appearance {
  theme: keyof typeof THEMES | 'custom'
  customBg: string
  customFg: string
  font: keyof typeof FONTS
  size: number
  lineHeight: number
  /** 0 (narrow) to 4 (wide). */
  margins: number
  justify: boolean
  flow: 'pages' | 'scroll'
  twoColumns: boolean
  /** For PDF: the whole page, its full width, or an enlargement of the whole page. */
  pageZoom: 'page' | 'width' | number
  pageInvert: boolean
}

export const THEMES = {
  light: { name: 'Light', bg: '#fbfcfb', fg: '#1a1f1d' },
  sepia: { name: 'Sepia', bg: '#f1e4c9', fg: '#3d2e1a' },
  dark: { name: 'Dark', bg: '#1e2523', fg: '#c6cfca' },
  black: { name: 'Black', bg: '#000000', fg: '#a4aca8' },
}

export const FONTS = {
  literata: { name: 'Literata', css: '"Literata Variable"' },
  ptserif: { name: 'PT Serif', css: '"PT Serif"' },
  sans: { name: 'Source Sans', css: '"Source Sans 3 Variable"' },
  golos: { name: 'Golos Text', css: '"Golos Text Variable"' },
  georgia: { name: 'Georgia', css: 'Georgia' },
  book: { name: "The book's own font", css: null },
}

const DEFAULTS: Appearance = {
  theme: 'light', customBg: '#dfe7e1', customFg: '#20302a', font: 'literata', size: 19, lineHeight: 1.5,
  margins: 2, justify: true, flow: 'pages', twoColumns: true, pageZoom: 'page', pageInvert: false,
}

const KEY = 'appearance'

export function loadAppearance(): Appearance {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return DEFAULTS }
}

export function saveAppearance(appearance: Appearance) {
  localStorage.setItem(KEY, JSON.stringify(appearance))
}

export const colorsOf = (a: Appearance) =>
  a.theme === 'custom' ? { bg: a.customBg, fg: a.customFg } : THEMES[a.theme]

export const isDark = (color: string) => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
  return r * 0.299 + g * 0.587 + b * 0.114 < 128
}

const FILES = import.meta.glob<string>([
  '/node_modules/@fontsource-variable/{literata,golos-text,source-sans-3}/files/*-wght-{normal,italic}.woff2',
  '/node_modules/@fontsource/pt-serif/files/*-{400,700}-{normal,italic}.woff2',
], { query: '?url', import: 'default', eager: true })
const URLS = new Map(Object.entries(FILES).map(([path, url]) => [path.split('/').at(-1)!, url]))

/** The bundled fonts, with full addresses so they also load inside book pages. */
export const FONT_FACES = [
  literata, literataItalic, golos, sans, sansItalic, serif, serifItalic, serifBold, serifBoldItalic,
].join('\n').replace(/src:[^;]+;/g, src => {
  const file = /files\/([^)]+\.woff2)/.exec(src)![1]
  return `src: url("${new URL(URLS.get(file)!, location.href)}") format("woff2");`
})

/** Styles for the text inside a book. They win over the book's own. */
export function bookCss(a: Appearance) {
  const { bg, fg } = colorsOf(a)
  const font = FONTS[a.font].css
  return `${font && font !== 'Georgia' ? FONT_FACES : ''}
    html {
      background: ${bg} !important; color: ${fg} !important; font-size: ${a.size}px !important;
      color-scheme: ${isDark(bg) ? 'dark' : 'light'};
    }
    body { background: transparent !important; color: inherit !important; font-size: 1rem !important; }
    body *:not(img, svg, svg *) { background-color: transparent !important; color: inherit !important; }
    a[href] { text-decoration-thickness: 1px !important; text-underline-offset: .15em; }
    ${font ? `body, body *:not(pre, code, kbd, samp, pre *, code *) { font-family: ${font}, serif !important; }` : ''}
    p, li, blockquote, dd, div { line-height: ${a.lineHeight} !important; }
    p, li, blockquote, dd {
      text-align: ${a.justify ? 'justify' : 'start'}; hyphens: ${a.justify ? 'auto' : 'manual'};
      hanging-punctuation: allow-end last; widows: 2; orphans: 2;
    }
    img { max-width: 100%; }
  `
}
