/// <reference types="vite/client" />
declare module '*/foliate-js/view.js' {
  export const makeBook: (file: File) => Promise<import('./reader/types.ts').FlowBook>
}
declare module '*/foliate-js/fb2.js' {
  export const makeFB2: (file: Blob) => Promise<import('./reader/types.ts').FlowBook>
}

/** From package.json. */
declare const __VERSION__: string
