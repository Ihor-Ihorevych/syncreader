import type { PageSource } from './types.ts'

const PICTURE = /\.(jpe?g|png|gif|webp|avif|bmp)$/i
/** Files that archivers leave behind look like pictures, but are not. */
export const isPicture = (name: string) => PICTURE.test(name) && !/(^|\/)(__MACOSX\/|\._)/.test(name)
/** Decoded pictures take a lot of memory. */
const KEEP = 4

/** A comic: a zip file with a picture for each page. */
export async function openComic(file: Blob): Promise<PageSource> {
  const { configure, ZipReader, BlobReader, BlobWriter } = await import('../../vendor/foliate-js/vendor/zip.js')
  configure({ useWebWorkers: false })
  const order = new Intl.Collator([], { numeric: true })
  const pages = (await new ZipReader(new BlobReader(file)).getEntries())
    .filter(entry => !entry.directory && isPicture(entry.filename))
    .sort((a, b) => order.compare(a.filename, b.filename))
  if (!pages.length) throw new Error('This comic has no pictures')

  const pictures = new Map<number, Promise<ImageBitmap>>()
  function picture(page: number) {
    const found = pictures.get(page) ?? pages[page - 1].getData(new BlobWriter()).then(createImageBitmap)
    pictures.delete(page)
    pictures.set(page, found) // now the last to be dropped
    for (const old of [...pictures.keys()].slice(0, -KEEP)) drop(old)
    return found
  }
  function drop(page: number) {
    pictures.get(page)?.then(bitmap => bitmap.close(), () => {})
    pictures.delete(page)
  }

  return {
    count: pages.length,
    toc: [],
    title: null,
    author: null,
    async size(page) {
      const { width, height } = await picture(page)
      return { width, height }
    },
    text: async () => '',
    render(page, canvas, scale) {
      let cancelled = false
      const done = picture(page).then(bitmap => {
        if (cancelled) return
        canvas.width = Math.floor(bitmap.width * scale)
        canvas.height = Math.floor(bitmap.height * scale)
        const context = canvas.getContext('2d')!
        context.imageSmoothingQuality = 'high'
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        if (page < pages.length) picture(page + 1).catch(() => {}) // most likely the next one
      })
      return { done, cancel: () => { cancelled = true } }
    },
    destroy() { for (const page of [...pictures.keys()]) drop(page) },
  }
}
