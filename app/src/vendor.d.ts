/// <reference types="vite/client" />
declare module '*/foliate-js/view.js' {
  export const makeBook: (file: File) => Promise<import('./reader/types.ts').FlowBook>
}
declare module '*/foliate-js/fb2.js' {
  export const makeFB2: (file: Blob) => Promise<import('./reader/types.ts').FlowBook>
}
declare module '*/foliate-js/vendor/zip.js' {
  interface Entry { filename: string; directory: boolean; getData(writer: BlobWriter): Promise<Blob> }
  export const configure: (options: { useWebWorkers: boolean }) => void
  export class BlobReader { constructor(file: Blob) }
  export class BlobWriter {}
  export class ZipReader { constructor(reader: BlobReader); getEntries(): Promise<Entry[]> }
}

/** From package.json. */
declare const __VERSION__: string
