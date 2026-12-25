package dev.yuga.textservices

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

private const val GOOGLE_TRANSLATE = "com.google.android.apps.translate"

@InvokeArg
class TextArgs {
  lateinit var text: String
}

/**
 * Selected text to the apps that take it: for Look up, any app offering to
 * process selected text (dictionaries, translators, search), from a chooser;
 * for Translate, a translator app. `handled: false` when there is none, and
 * the app falls back to an online one.
 */
@TauriPlugin
class TextServicesPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun lookUp(invoke: Invoke) {
    val text = invoke.parseArgs(TextArgs::class.java).text
    val intent = processText(text)
    resolve(invoke, canHandle(intent) && start(Intent.createChooser(intent, "Look up")))
  }

  @Command
  fun translate(invoke: Invoke) {
    val text = invoke.parseArgs(TextArgs::class.java).text
    val candidates = buildList {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        add(Intent(Intent.ACTION_TRANSLATE).putExtra(Intent.EXTRA_TEXT, text))
      }
      add(processText(text).setPackage(GOOGLE_TRANSLATE))
    }
    resolve(invoke, candidates.firstOrNull(::canHandle)?.let(::start) ?: false)
  }

  private fun processText(text: String) =
    Intent(Intent.ACTION_PROCESS_TEXT)
      .setType("text/plain")
      .putExtra(Intent.EXTRA_PROCESS_TEXT, text)
      .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)

  @Suppress("DEPRECATION") // The flags overload is API 33+.
  private fun canHandle(intent: Intent) =
    activity.packageManager.queryIntentActivities(intent, 0).isNotEmpty()

  private fun start(intent: Intent): Boolean =
    try {
      activity.startActivity(intent)
      true
    } catch (e: ActivityNotFoundException) {
      false
    }

  private fun resolve(invoke: Invoke, handled: Boolean) =
    invoke.resolve(JSObject().put("handled", handled))
}
