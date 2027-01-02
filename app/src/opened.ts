import { Channel, invoke, isTauri } from '@tauri-apps/api/core'

/** The files that were opened with the installed app since the last call. See `src-tauri/src/opened.rs`. */
export async function openedFiles(): Promise<File[]> {
  if (!isTauri()) return []
  const parts: ArrayBuffer[] = []
  let received = 0, total = Infinity, done = () => {}
  const complete = new Promise<void>(resolve => { done = resolve })
  const check = () => { if (received >= total) done() }
  const contents = new Channel<ArrayBuffer>(part => { parts.push(part); received += part.byteLength; check() })
  const files = await invoke<{ name: string; size: number }[]>('opened_files', { contents })
  total = files.reduce((sum, file) => sum + file.size, 0)
  check()
  await complete
  // All files come in one stream.
  const stream = new Blob(parts)
  let at = 0
  return files.map(({ name, size }) => new File([stream.slice(at, at += size)], name))
}
