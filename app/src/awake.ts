import { invoke, isTauri } from '@tauri-apps/api/core'

/** After this long without a sign of the reader, the screen may turn off as usual. */
const IDLE_MS = 10 * 60_000

/**
 * Keeps the screen on while a book is open. Call the result at every sign that somebody is reading.
 * On Android this is also when the volume keys turn pages, see `ReadingPlugin.kt`.
 */
export function keepAwake(closed: AbortSignal) {
  const onAndroid = isTauri() && /Android/.test(navigator.userAgent)
  let awake = false, timer: ReturnType<typeof setTimeout> | undefined
  let lock: Promise<WakeLockSentinel | null> | null = null

  function apply() {
    if (onAndroid) return void invoke('set_reading', { open: !closed.aborted, awake }).catch(console.error)
    void lock?.then(held => held?.release()).catch(() => {})
    // Refused, for example, when the battery is low.
    lock = awake ? navigator.wakeLock?.request('screen').catch(() => null) ?? null : null
  }
  function set(on: boolean) {
    if (on === awake && !closed.aborted) return
    awake = on
    apply()
  }
  function reading() {
    if (closed.aborted) return
    clearTimeout(timer)
    timer = setTimeout(() => set(false), IDLE_MS)
    set(true)
  }

  // Browsers let go of the screen when the page is out of sight.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { awake = false; reading() } }, { signal: closed })
  closed.addEventListener('abort', () => { clearTimeout(timer); set(false) })
  reading()
  return reading
}
