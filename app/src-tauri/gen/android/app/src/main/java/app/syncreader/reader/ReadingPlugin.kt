package app.syncreader.reader

import android.app.Activity
import android.media.AudioManager
import android.view.KeyEvent
import android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class ReadingArgs {
  var open = false
  var awake = false
}

/** While a book is open, keeps the screen on and turns pages with the volume keys. */
@TauriPlugin
class ReadingPlugin(private val activity: Activity) : Plugin(activity) {
  private val audio = activity.getSystemService(AudioManager::class.java)
  private var page: WebView? = null
  private var open = false

  override fun load(webView: WebView) {
    super.load(webView)
    page = webView
    current = this
  }

  @Command
  fun set(invoke: Invoke) {
    val args = invoke.parseArgs(ReadingArgs::class.java)
    activity.runOnUiThread {
      open = args.open
      if (args.awake) activity.window.addFlags(FLAG_KEEP_SCREEN_ON) else activity.window.clearFlags(FLAG_KEEP_SCREEN_ON)
      invoke.resolve()
    }
  }

  /** True if this key has done its work. With music or a call on, the keys are for the volume. */
  fun turnPage(event: KeyEvent): Boolean {
    val key = when (event.keyCode) {
      KeyEvent.KEYCODE_VOLUME_DOWN -> "PageDown"
      KeyEvent.KEYCODE_VOLUME_UP -> "PageUp"
      else -> return false
    }
    if (!open || audio.isMusicActive || audio.mode != AudioManager.MODE_NORMAL) return false
    // Holding a key turns one page.
    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0)
      page?.evaluateJavascript("dispatchEvent(new KeyboardEvent('keydown', { key: '$key' }))", null)
    return true
  }

  companion object {
    var current: ReadingPlugin? = null
  }
}
