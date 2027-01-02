package app.syncreader.reader

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.WebView
import androidx.core.content.IntentCompat
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import kotlin.concurrent.thread

/** Receives files through "Open with" and "Share", and copies them to where the app can read them. */
@TauriPlugin
class OpenedPlugin(private val activity: Activity) : Plugin(activity) {
  private val folder = File(activity.cacheDir, "opened")
  private val waiting = mutableListOf<Uri>()
  private var page: WebView? = null

  override fun load(webView: WebView) {
    super.load(webView)
    page = webView
    folder.deleteRecursively()
    // Coming back from the list of recent apps repeats the old request.
    if (activity.intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) receive(activity.intent)
  }

  override fun onNewIntent(intent: Intent) {
    receive(intent)
    page?.evaluateJavascript("dispatchEvent(new Event('opened-files'))", null)
  }

  private fun receive(intent: Intent) {
    val files = when (intent.action) {
      Intent.ACTION_VIEW -> listOfNotNull(intent.data)
      Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
      Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
      else -> return
    }
    // Other apps may only hand over what they own. With any other address they could point at this app's own files.
    synchronized(waiting) { waiting.addAll(files.filter { it.scheme == "content" && it.authority?.startsWith(activity.packageName) == false }) }
  }

  @Command
  fun take(invoke: Invoke) {
    val files = synchronized(waiting) { waiting.toList().also { waiting.clear() } }
    thread {
      val paths = JSArray()
      for (file in files) paths.put(copy(file).path)
      invoke.resolve(JSObject().put("paths", paths))
    }
  }

  /** Empty if the other app does not let it be read, which the page then says. */
  private fun copy(from: Uri): File {
    // A folder for each, because two files may have the same name.
    val to = File(File(folder, System.nanoTime().toString()).apply { mkdirs() }, nameOf(from))
    try {
      activity.contentResolver.openInputStream(from)!!.use { input -> to.outputStream().use { input.copyTo(it) } }
    } catch (e: Exception) {
      to.writeBytes(ByteArray(0))
    }
    return to
  }

  private fun nameOf(file: Uri): String {
    val given = try {
      activity.contentResolver.query(file, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { if (it.moveToFirst()) it.getString(0) else null }
    } catch (e: Exception) { null }
    return File(given ?: file.lastPathSegment ?: "").name.ifBlank { "book" }
  }
}
