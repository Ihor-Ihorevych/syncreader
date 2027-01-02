import { unzipSync } from 'fflate'
import { makeBook } from '../vendor/foliate-js/view.js'
import { makeFB2 } from '../vendor/foliate-js/fb2.js'
import { isPicture, openComic } from './reader/comic.ts'
import { decodeText, parseText } from './text.ts'
import type { Kind, Series } from './store.ts'
import type { FlowBook, PageSource } from './reader/types.ts'

export type OpenBook = { type: 'flow'; book: FlowBook } | { type: 'pages'; source: PageSource }
export interface Details { title: string; author: string | null; series: Series | null; cover: Blob | null }

export const ACCEPT = '.fb2,.fb2.zip,.fbz,.zip,.epub,.mobi,.azw,.azw3,.prc,.cbz,.txt,.pdf'
export const FORMATS = 'FB2, EPUB, MOBI, AZW3, CBZ, TXT or PDF'
/** A file name without the ending, and readable. */
export const plainName = (name: string) =>
  name.replace(/\.(fb2\.zip|fbz|zip|fb2|epub|mobi|azw3?|prc|cbz|txt|text|pdf)$/i, '').replaceAll('_', ' ').trim() || name

const latin1 = new TextDecoder('latin1')
const isZip = (bytes: Uint8Array) => latin1.decode(bytes.subarray(0, 4)) === 'PK\x03\x04'

/** Looks at the content first, since file names are often wrong. Null if the format is not supported. */
export async function kindOf(file: Blob, name: string): Promise<Kind | null> {
  const bytes = new Uint8Array(await file.slice(0, 4096).arrayBuffer())
  const head = latin1.decode(bytes)
  if (head.slice(0, 1024).includes('%PDF-')) return 'pdf'
  if (head.slice(60, 68) === 'BOOKMOBI') return 'mobi'
  if (isZip(bytes)) {
    if (head.includes('application/epub+zip') || /\.epub$/i.test(name)) return 'epub'
    if (/\.cbz$/i.test(name)) return 'comic'
    const whole = new Uint8Array(await file.arrayBuffer())
    return fb2InZip(whole) ? 'fb2' : isComic(whole) ? 'comic' : null
  }
  if (head.includes('<FictionBook') || /\.fb2$/i.test(name)) return 'fb2'
  const isUtf16 = /^(\xff\xfe|\xfe\xff)/.test(head)
  return /\.(txt|text)$/i.test(name) && (isUtf16 || !head.includes('\0')) ? 'txt' : null
}

export async function openBook(file: Blob, kind: Kind, name: string): Promise<OpenBook> {
  if (kind === 'pdf') return { type: 'pages', source: await (await import('./reader/pdf.ts')).openPdf(file) }
  if (kind === 'comic') return { type: 'pages', source: await openComic(file) }
  if (kind === 'mobi' && await isLocked(file)) throw new Error('This book is copy-protected, so only Kindle can open it')
  if (kind === 'epub' || kind === 'mobi') return { type: 'flow', book: await makeBook(new File([file], name)) }
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (kind === 'txt') return { type: 'flow', book: makeTxt(decodeText(bytes)) }
  return { type: 'flow', book: await makeFB2(new Blob([readFb2(bytes)])) }
}

export async function detailsOf(opened: OpenBook, name: string): Promise<Details> {
  const fromName = plainName(name)
  if (opened.type === 'flow') {
    const { book } = opened, { metadata } = book
    return {
      title: textOf(metadata?.title) || fromName,
      author: [metadata?.author].flat().map(a => textOf(a)).filter(Boolean).join(', ') || null,
      series: seriesOf(metadata?.belongsTo?.series),
      cover: await shrink(async () => await book.getCover?.() ?? null),
    }
  }
  const { source } = opened
  return {
    // Many PDFs carry a leftover title from whatever program made them.
    title: source.title && !/\.(docx?|indd|tex|qxd|pdf)$|^(untitled|microsoft word)/i.test(source.title) ? source.title : fromName,
    author: source.author,
    series: null,
    cover: await shrink(async () => {
      const canvas = document.createElement('canvas')
      await source.render(1, canvas, 480 / (await source.size(1)).width).done
      return new Promise(resolve => canvas.toBlob(resolve))
    }),
  }
}

/** The first series with a name. Numbers may be missing, or anything. */
export function seriesOf(value: unknown): Series | null {
  for (const series of [value].flat() as ({ name?: unknown; position?: unknown } | null | undefined)[]) {
    const name = textOf(series?.name).replace(/\s+/g, ' ')
    const number = parseFloat(String(series?.position ?? ''))
    if (name) return { name, number: Number.isFinite(number) ? number : null }
  }
  return null
}

/** Names come as text, as {name}, or as one text per language. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (!value || typeof value !== 'object') return ''
  return 'name' in value ? textOf(value.name) : textOf(Object.values(value)[0])
}

async function shrink(load: () => Promise<Blob | null>) {
  try {
    const image = await load()
    if (!image) return null
    const bitmap = await createImageBitmap(image)
    const scale = Math.min(1, 480 / bitmap.width)
    const canvas = document.createElement('canvas') // older Safari cannot do this off the page
    canvas.width = Math.ceil(bitmap.width * scale)
    canvas.height = Math.ceil(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.85))
  } catch {
    return null // a book without a usable cover is still a book
  }
}

const fb2InZip = (bytes: Uint8Array) => {
  try {
    return Object.values(unzipSync(bytes, { filter: f => /\.fb2$/i.test(f.name) }))[0] as Uint8Array | undefined
  } catch { return undefined }
}

/** Pictures and hardly anything else. */
const isComic = (bytes: Uint8Array) => {
  let pictures = 0, others = 0
  try {
    unzipSync(bytes, { filter: ({ name }) => {
      if (isPicture(name)) pictures++
      else if (!/\/$|\.(xml|txt|nfo|db)$|__MACOSX|\.DS_Store/i.test(name)) others++
      return false
    } })
  } catch { return false }
  return pictures > 0 && !others
}

/** Whether a Kindle book is encrypted: a number in its first record says so. */
async function isLocked(file: Blob) {
  const start = new DataView(await file.slice(78, 82).arrayBuffer()).getUint32(0)
  return new DataView(await file.slice(start + 12, start + 14).arrayBuffer()).getUint16(0) !== 0
}

const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos'])

/** Returns well-formed XML, mending the mistakes that FB2 files commonly have. */
function readFb2(bytes: Uint8Array) {
  if (isZip(bytes)) bytes = fb2InZip(bytes)!
  const text = decodeFb2(bytes)
    .replace(/^[^<]*(<\?xml[^>]*\?>)?/, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
  if (isWellFormed(text)) return text
  const decoder = document.createElement('textarea')
  const mended = text
    .replace(/&(#\d+|#x[\da-f]+|\w+);|&/gi, (match, entity?: string) => {
      if (!entity) return '&amp;'
      if (entity.startsWith('#') || XML_ENTITIES.has(entity)) return match
      decoder.innerHTML = match
      return decoder.value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    })
    .replace(/<(?![a-z_/!?])/gi, '&lt;')
    .replace(/<FictionBook[^>]*>/, root => ['l', 'xlink'].reduce((tag, prefix) =>
      tag.includes(`xmlns:${prefix}=`) ? tag : tag.replace(/>$/, ` xmlns:${prefix}="http://www.w3.org/1999/xlink">`), root))
  if (isWellFormed(mended)) return mended
  throw new Error('This FB2 file is damaged')
}

function decodeFb2(bytes: Uint8Array) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* not UTF-8 */ }
  const declared = /encoding\s*=\s*["']([\w-]+)["']/.exec(latin1.decode(bytes.subarray(0, 200)))?.[1]
  if (declared && !/^utf/i.test(declared))
    try { return new TextDecoder(declared).decode(bytes) } catch { /* unknown name */ }
  return decodeText(bytes)
}

const isWellFormed = (xml: string) =>
  !new DOMParser().parseFromString(xml, 'application/xml').querySelector('parsererror')

const escape = (text: string) => text.replace(/[&<\x00-\x08\x0b\x0c\x0e-\x1f]/g, c => c === '&' ? '&amp;' : c === '<' ? '&lt;' : '')

function makeTxt(text: string): FlowBook {
  const sections = parseText(text)
  const urls: string[] = []
  return {
    sections: sections.map(({ title, paragraphs }, id) => {
      const html = `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title/>`
        + `<style>p { margin: 0; text-indent: 1.5em } h2 { margin: 2em 0 1em; text-align: center }</style></head>`
        + `<body>${title ? `<h2>${escape(title)}</h2>` : ''}${paragraphs.map(p => `<p>${escape(p)}</p>`).join('')}</body></html>`
      return {
        id, size: html.length,
        load: () => {
          urls[id] ??= URL.createObjectURL(new Blob([html], { type: 'application/xhtml+xml' }))
          return urls[id]
        },
        createDocument: () => new DOMParser().parseFromString(html, 'application/xhtml+xml'),
      }
    }),
    toc: sections.flatMap(({ title }, i) => title ? [{ label: title, href: String(i) }] : []),
    resolveHref: href => ({ index: Number(href) }),
    splitTOCHref: href => [Number(href), null],
    getTOCFragment: doc => doc.documentElement,
    destroy: () => urls.forEach(url => URL.revokeObjectURL(url)),
  }
}
