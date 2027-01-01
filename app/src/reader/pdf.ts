import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PageSource, TocItem } from './types.ts'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const asset = (folder: string) => new URL(`/pdfjs/${folder}/`, location.href).href

export async function openPdf(file: Blob): Promise<PageSource> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: asset('cmaps'), standardFontDataUrl: asset('standard_fonts'), wasmUrl: asset('wasm'), iccUrl: asset('iccs'),
  })
  const pdf = await task.promise.catch(error => {
    throw error.name === 'PasswordException' ? new Error('This PDF is protected with a password') : error
  })
  const info = (await pdf.getMetadata().catch(() => null))?.info as { Title?: string; Author?: string } | undefined

  type Outline = Awaited<ReturnType<typeof pdf.getOutline>>
  const readOutline = async (items: Outline, depth = 0): Promise<TocItem[]> => {
    const toc: TocItem[] = []
    for (const item of items ?? []) {
      const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest
      const index = dest && await (typeof dest[0] === 'number' ? dest[0] : pdf.getPageIndex(dest[0]))
      if (typeof index === 'number') toc.push({ label: item.title, depth, target: `page:${index + 1}` })
      toc.push(...await readOutline(item.items, depth + 1))
    }
    return toc
  }

  return {
    count: pdf.numPages,
    toc: await pdf.getOutline().then(items => readOutline(items)).catch(() => []),
    title: info?.Title?.trim() || null,
    author: info?.Author?.trim() || null,
    async size(page) {
      const { width, height } = (await pdf.getPage(page)).getViewport({ scale: 1 })
      return { width, height }
    },
    async text(page) {
      const { items } = await (await pdf.getPage(page)).getTextContent()
      return items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('')
    },
    render(page, canvas, scale) {
      let cancelled = false
      let render: pdfjs.RenderTask | undefined
      const done = pdf.getPage(page).then(async proxy => {
        if (cancelled) return
        const viewport = proxy.getViewport({ scale })
        canvas.width = Math.floor(viewport.width)
        canvas.height = Math.floor(viewport.height)
        render = proxy.render({ canvas, viewport })
        await render.promise
      })
      return { done, cancel: () => { cancelled = true; render?.cancel() } }
    },
    destroy: () => void task.destroy(),
  }
}
