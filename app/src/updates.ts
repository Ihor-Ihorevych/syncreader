import { invoke, isTauri } from '@tauri-apps/api/core'

const EVERY_MS = 6 * 3_600_000

/** Looks for new versions of the installed app. `src-tauri/src/updates.rs` downloads and installs them. */
class Updates extends EventTarget {
  /** The version that is downloaded and can be installed. */
  ready: string | null = null
  #last = 0

  watch() {
    if (!isTauri()) return
    void this.#look()
    setInterval(() => void this.#look(), EVERY_MS / 6)
    // A phone stops timers while the app is away.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void this.#look() })
  }

  async #look() {
    if (Date.now() - this.#last < EVERY_MS) return
    this.#last = Date.now()
    try {
      this.ready = await invoke<string | null>('find_update')
      this.dispatchEvent(new Event('change'))
    } catch (error) { console.info('No update:', error) } // most often, the device is offline
  }

  /** On Windows the app closes and opens again. On Android the system asks first. */
  install() { return invoke('install_update') }
}

export const updates = new Updates()
