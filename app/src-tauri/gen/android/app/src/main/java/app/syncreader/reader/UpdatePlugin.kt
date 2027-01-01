package app.syncreader.reader

import android.app.Activity
import android.content.Intent
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.InputStream
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.thread
import org.json.JSONObject

@InvokeArg
class FindArgs {
  lateinit var manifest: String
}

/** Downloads new versions. Android itself refuses an app that is not signed with the same key as this one. */
@TauriPlugin
class UpdatePlugin(private val activity: Activity) : Plugin(activity) {
  private val folder = File(activity.cacheDir, "update")
  private var ready: File? = null

  @Command
  fun find(invoke: Invoke) {
    val address = invoke.parseArgs(FindArgs::class.java).manifest
    thread {
      try {
        val latest = JSONObject(open(address).use { it.readBytes().decodeToString() })
        val android = latest.getJSONObject("android")
        val code = android.getLong("versionCode")
        val installed = PackageInfoCompat.getLongVersionCode(activity.packageManager.getPackageInfo(activity.packageName, 0))
        ready = if (code > installed) download(android.getString("url"), code) else null
        if (ready == null) folder.deleteRecursively()
        invoke.resolve(JSObject().put("version", if (ready == null) null else latest.getString("version")))
      } catch (e: Exception) {
        invoke.reject(e.message ?: e.toString())
      }
    }
  }

  @Command
  fun install(invoke: Invoke) {
    val file = ready?.takeIf { it.exists() } ?: return invoke.reject("There is no update to install")
    try {
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
      activity.startActivity(Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.toString())
    }
  }

  private fun download(url: String, code: Long): File {
    val file = File(folder, "$code.apk")
    if (isVersion(file, code)) return file
    folder.deleteRecursively()
    folder.mkdirs()
    open(url).use { from -> file.outputStream().use { from.copyTo(it) } }
    if (!isVersion(file, code)) {
      file.delete()
      throw Exception("The downloaded update is damaged")
    }
    return file
  }

  /** An incomplete file cannot be read as an app at all. */
  private fun isVersion(file: File, code: Long) = file.exists() &&
    activity.packageManager.getPackageArchiveInfo(file.path, 0)?.let { PackageInfoCompat.getLongVersionCode(it) == code } == true

  private fun open(url: String): InputStream {
    val connection = URL(url).openConnection() as HttpsURLConnection
    connection.connectTimeout = 15_000
    connection.readTimeout = 30_000
    return connection.inputStream
  }
}
