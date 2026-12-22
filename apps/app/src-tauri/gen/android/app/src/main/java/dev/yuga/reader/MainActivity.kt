package dev.yuga.reader

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private val io = Executors.newSingleThreadExecutor()
  private val counter = AtomicLong()

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Android 15+ draws apps edge-to-edge, but the system WebView reports
    // CSS env(safe-area-inset-*) as 0. Pad the content view natively so the
    // web UI never sits under the status bar, gesture bar, cutout or keyboard.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }

    // A recreated activity gets the original intent again: it was handled then.
    if (savedInstanceState == null) receive(sharedUris(intent))
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    receive(sharedUris(intent))
  }

  /** Books from the share sheet (SEND, SEND_MULTIPLE) or "Open with" (VIEW). */
  private fun sharedUris(intent: Intent?): List<Uri> = when (intent?.action) {
    Intent.ACTION_VIEW -> listOfNotNull(intent.data)
    Intent.ACTION_SEND ->
      listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
    Intent.ACTION_SEND_MULTIPLE ->
      IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    else -> emptyList()
  }

  /**
   * Copies shared books into the inbox (`app_data_dir/inbox`, see src/inbox.rs),
   * where the frontend imports them. Only this activity holds the grant to read
   * a content:// URI, so the copy happens here rather than in Rust.
   */
  private fun receive(uris: List<Uri>) {
    // file:// URIs from other apps would need storage permissions; content:// is the norm.
    val books = uris.filter { it.scheme == "content" }
    if (books.isEmpty()) return
    // Tauri's app_data_dir on Android is the activity's dataDir (PathPlugin.getDataDir).
    val inbox = File(dataDir, "inbox")
    io.execute {
      var received = false
      for (uri in books) {
        try {
          inbox.mkdirs()
          val name = "${System.currentTimeMillis()}-${counter.getAndIncrement()}-${sanitise(displayName(uri))}"
          val partial = File(inbox, "$name.partial")
          val copied = contentResolver.openInputStream(uri)?.use { input ->
            partial.outputStream().use {
              input.copyTo(it)
              // Durable before the rename, or a crash can leave an empty book (see src/durable.rs).
              it.fd.sync()
            }
            true
          } ?: false
          if (copied && partial.renameTo(File(inbox, name))) received = true else partial.delete()
        } catch (e: Exception) {
          Log.w(TAG, "Could not receive $uri", e)
        }
      }
      // If the page is not loaded yet, it reads the inbox when it starts.
      if (received) runOnUiThread {
        webView?.evaluateJavascript("window.dispatchEvent(new Event('yuga:inbox'))", null)
      }
    }
  }

  private fun displayName(uri: Uri): String =
    try {
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) it.getString(0) else null
      }
    } catch (e: Exception) {
      null
    } ?: uri.lastPathSegment.orEmpty()

  override fun onDestroy() {
    io.shutdown()
    super.onDestroy()
  }

  companion object {
    private const val TAG = "YugaInbox"
    private const val MAX_NAME = 120

    /** Same rules as `sanitise` in src/inbox.rs. */
    fun sanitise(name: String): String {
      var out = name
        .map { if (it.isLetterOrDigit() && it.code < 128 || it in "._-") it else '_' }
        .joinToString("")
        .trimStart('.')
        .take(MAX_NAME)
      while (out.endsWith(".partial")) out = out.removeSuffix(".partial")
      return out.ifEmpty { "book.epub" }
    }
  }
}
