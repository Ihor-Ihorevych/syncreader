import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { backup as copyDatabase } from 'node:sqlite'

const nameFor = time => `syncreader-${new Date(time).toISOString().slice(0, 10)}.db`

/** Copies the database and any new book files to `dest`, keeping the `keep` newest database copies. */
export async function backup(db, dir, dest, { now = Date.now, keep = 14 } = {}) {
  const books = join(dest, 'books')
  mkdirSync(books, { recursive: true })
  // Written under another name first, so a crash cannot leave a half-finished copy that looks complete.
  const partial = join(dest, 'partial')
  rmSync(partial, { force: true })
  await copyDatabase(db, partial)
  renameSync(partial, join(dest, nameFor(now())))

  for (const id of readdirSync(join(dir, 'books'))) {
    if (existsSync(join(books, id))) continue
    copyFileSync(join(dir, 'books', id), partial, constants.COPYFILE_FICLONE)
    renameSync(partial, join(books, id))
  }
  const copies = readdirSync(dest).filter(f => /^syncreader-\d{4}-\d\d-\d\d\.db$/.test(f)).sort()
  for (const old of copies.slice(0, -keep)) rmSync(join(dest, old))
}

/** Backs up now if today's copy is missing, then checks again every hour. */
export function scheduleBackups(db, dir, dest, log = console.error) {
  const check = async () => {
    if (!existsSync(join(dest, nameFor(Date.now())))) await backup(db, dir, dest)
  }
  const run = () => check().catch(error => log('Backup failed:', error))
  run()
  return setInterval(run, 60 * 60_000)
}
