import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

export type Kind = 'fb2' | 'epub' | 'mobi' | 'txt' | 'pdf' | 'comic'
export interface Place { locator: string; fraction: number; readAt: number; device: string }

export interface Series { name: string; number: number | null }

export interface Book {
  /** SHA-256 of the file. */
  id: string
  kind: Kind | null
  /** File name. */
  name: string
  title: string | null
  author: string | null
  /** Missing if this version has not looked for it yet. */
  series?: Series | null
  addedAt: number
  /** The friend who shared it. */
  from?: string | null
  hasFile: boolean
  onServer: boolean
  /** Deleted here, but the server has not been told yet. */
  deleting: boolean
  place: Place | null
  /** The place has not been sent yet. */
  pending: boolean
  /** `readAt` of the newest place the server is known to have. */
  serverReadAt: number
}

interface Schema extends DBSchema {
  books: { key: string; value: Book }
  files: { key: string; value: Stored }
  covers: { key: string; value: Stored }
}

/** Private Safari windows cannot store a Blob, so there it is taken apart. */
type Stored = Blob | { type: string; bytes: ArrayBuffer }
const pack = async (blob?: Blob | null) => blob && { type: blob.type, bytes: await blob.arrayBuffer() }
const unpack = (stored?: Stored) => !stored || stored instanceof Blob ? stored : new Blob([stored.bytes], { type: stored.type })

/** Everything kept on this device for one account. */
export class Store {
  #db: IDBPDatabase<Schema>
  private constructor(db: IDBPDatabase<Schema>) { this.#db = db }

  static async open(name: string) {
    return new Store(await openDB<Schema>(name, 1, {
      upgrade(db) {
        db.createObjectStore('books', { keyPath: 'id' })
        db.createObjectStore('files')
        db.createObjectStore('covers')
      },
    }))
  }

  close() { this.#db.close() }

  get(id: string) { return this.#db.get('books', id) }
  async file(id: string) { return unpack(await this.#db.get('files', id)) }
  async cover(id: string) { return unpack(await this.#db.get('covers', id)) }

  /** Every record, including books waiting to be deleted on the server. */
  all() { return this.#db.getAll('books') }
  async list() { return (await this.all()).filter(b => !b.deleting) }

  async add(
    book: Pick<Book, 'id' | 'name' | 'kind'> & Partial<Pick<Book, 'title' | 'author' | 'series'>>,
    file: Blob, cover?: Blob | null,
  ) {
    await this.#change(book.id, old => ({
      ...blank, addedAt: Date.now(), ...old, ...book, hasFile: true, deleting: false,
    }), { file, cover })
  }

  /** Adds or updates a book this device has only heard of from the server. */
  async addRemote(book: Pick<Book, 'id' | 'name' | 'addedAt' | 'from'>, place: Place | null) {
    return (await this.#change(book.id, old => old
      ? { ...old, name: book.name, addedAt: book.addedAt, from: book.from, onServer: true }
      : { ...blank, ...book, onServer: true, place, serverReadAt: place?.readAt ?? 0 }))!
  }

  async addFile(id: string, file: Blob, details: Partial<Pick<Book, 'kind' | 'title' | 'author' | 'series'>> = {}, cover?: Blob | null) {
    await this.#change(id, old => old && { ...old, ...details, hasFile: true }, { file, cover })
  }

  /** Changes a book if it still exists, as one step that nothing can interrupt. */
  update(id: string, change: (book: Book) => Partial<Book>) {
    return this.#change(id, old => old && { ...old, ...change(old) })
  }

  async savePlace(id: string, { locator, fraction }: Pick<Place, 'locator' | 'fraction'>, device: string) {
    await this.update(id, () => ({ place: { locator, fraction, readAt: Date.now(), device }, pending: true }))
  }

  async removeFile(id: string) {
    const tx = this.#db.transaction(['books', 'files'], 'readwrite')
    const book = await tx.objectStore('books').get(id)
    if (book) await tx.objectStore('books').put({ ...book, hasFile: false })
    await tx.objectStore('files').delete(id)
    await tx.done
  }

  async deleteEverywhere(id: string) {
    const book = await this.get(id)
    if (!book?.onServer) return this.forget(id)
    await this.removeFile(id)
    await this.update(id, () => ({ deleting: true }))
  }

  async forget(id: string) {
    const tx = this.#db.transaction(['books', 'files', 'covers'], 'readwrite')
    await Promise.all((['books', 'files', 'covers'] as const).map(name => tx.objectStore(name).delete(id)))
    await tx.done
  }

  async #change(
    id: string, change: (old: Book | undefined) => Book | undefined,
    { file, cover }: { file?: Blob; cover?: Blob | null } = {},
  ) {
    try {
      return await this.#write(id, change, file, cover)
    } catch (error) {
      if ((error as Error).name !== 'UnknownError' || !(file || cover)) throw error
      return this.#write(id, change, await pack(file), await pack(cover))
    }
  }

  async #write(id: string, change: (old: Book | undefined) => Book | undefined, file?: Stored | null, cover?: Stored | null) {
    const tx = this.#db.transaction(['books', 'files', 'covers'], 'readwrite')
    tx.done.catch(() => {}) // a failed step below reports it
    const books = tx.objectStore('books')
    const book = change(await books.get(id))
    if (book) {
      await books.put(book)
      if (file) await tx.objectStore('files').put(file, id)
      if (cover) await tx.objectStore('covers').put(cover, id)
    }
    await tx.done
    return book
  }
}

const blank = {
  kind: null, title: null, author: null, hasFile: false, onServer: false, deleting: false,
  place: null, pending: false, serverReadAt: 0,
} satisfies Partial<Book>
