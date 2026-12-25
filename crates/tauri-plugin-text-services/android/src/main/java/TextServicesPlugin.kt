package dev.yuga.textservices

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ResolveInfo
import android.os.Build
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/** Translator apps, in order of preference; each takes selected text. */
private val TRANSLATORS = listOf(
  "com.google.android.apps.translate",
  "com.microsoft.translator",
  "com.deepl.mobiletranslator",
  "ru.yandex.translate",
  "com.naver.labs.translator",
)

/**
 * Apps that take selected text but don't define it: search, reading aloud
 * (TalkBack's Select to Speak, the speech engine). Translators are for
 * Translate.
 */
private val NOT_DICTIONARIES = setOf(
  "com.google.android.googlequicksearchbox",
  "com.google.android.marvin.talkback",
  "com.google.android.tts",
  "com.samsung.android.bixby.agent",
) + TRANSLATORS

/**
 * Selected text to the apps that handle it: for Look up, a dictionary app
 * (from a chooser if there are several); for Translate, a translator app.
 * `handled: false` when there is none, and the app falls back to an online
 * dictionary or translator.
 */
@TauriPlugin
class TextServicesPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun lookUp(invoke: Invoke) {
    val text = invoke.parseArgs(TextArgs::class.java).text
    val intent = processText(text)
    val dictionaries = handlers(intent).filter { it.activityInfo.packageName !in NOT_DICTIONARIES }
    val handled = when (dictionaries.size) {
      0 -> false
      1 -> start(Intent(intent).setComponent(componentOf(dictionaries[0])))
      else -> {
        val excluded = handlers(intent)
          .filter { it.activityInfo.packageName in NOT_DICTIONARIES }
          .map(::componentOf)
          .toTypedArray()
        start(
          Intent.createChooser(intent, "Look up")
            .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, excluded),
        )
      }
    }
    resolve(invoke, handled)
  }

  @Command
  fun translate(invoke: Invoke) {
    val text = invoke.parseArgs(TextArgs::class.java).text
    val translator = TRANSLATORS.asSequence()
      .map { processText(text).setPackage(it) }
      .firstOrNull { handlers(it).isNotEmpty() }
    // Else any app for the system's translate action, but not the search
    // app's, which only searches the web for the text.
    val other = if (translator == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val intent = Intent(Intent.ACTION_TRANSLATE).putExtra(Intent.EXTRA_TEXT, text)
      handlers(intent)
        .firstOrNull { it.activityInfo.packageName !in NOT_DICTIONARIES }
        ?.let { Intent(intent).setComponent(componentOf(it)) }
    } else null
    resolve(invoke, (translator ?: other)?.let(::start) ?: false)
  }

  private fun processText(text: String) =
    Intent(Intent.ACTION_PROCESS_TEXT)
      .setType("text/plain")
      .putExtra(Intent.EXTRA_PROCESS_TEXT, text)
      .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)

  @Suppress("DEPRECATION") // The flags overload is API 33+.
  private fun handlers(intent: Intent): List<ResolveInfo> =
    activity.packageManager.queryIntentActivities(intent, 0)
      .filter { it.activityInfo.packageName != activity.packageName }

  private fun componentOf(info: ResolveInfo) =
    ComponentName(info.activityInfo.packageName, info.activityInfo.name)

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

@InvokeArg
class TextArgs {
  lateinit var text: String
}
