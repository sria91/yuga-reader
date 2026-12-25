package dev.yuga.export

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class ShareArgs {
  lateinit var path: String
  lateinit var mime: String
}

/**
 * The share sheet for a file the app wrote to its cache's `exports/`, lent
 * through a FileProvider (see AndroidManifest.xml) to the app chosen.
 */
@TauriPlugin
class ExportPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun share(invoke: Invoke) {
    val args = invoke.parseArgs(ShareArgs::class.java)
    val exports = File(activity.cacheDir, "exports").canonicalFile
    val file = File(args.path).canonicalFile
    if (file.parentFile != exports || !file.isFile) {
      return invoke.reject("Not an export: ${args.path}")
    }
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.yuga.exports", file)
    val send = Intent(Intent.ACTION_SEND)
      .setType(args.mime)
      .putExtra(Intent.EXTRA_STREAM, uri)
      .putExtra(Intent.EXTRA_TITLE, file.name)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The chooser shows a preview, and grants the read, through the clip.
    send.clipData = ClipData.newRawUri(file.name, uri)
    activity.startActivity(Intent.createChooser(send, file.name))
    // Android doesn't say whether it was shared.
    invoke.resolve(JSObject().put("shared", true))
  }
}
