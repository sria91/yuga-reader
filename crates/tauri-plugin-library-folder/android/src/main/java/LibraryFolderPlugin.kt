package dev.yuga.libraryfolder

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/** Larger files are skipped rather than read into memory (MAX_BOOK_BYTES in lib.rs). */
private const val MAX_BOOK_BYTES = 512L * 1024 * 1024
private const val PREFS = "yuga.library-folder"
private const val TREE = "tree"
private const val NAME = "name"

@InvokeArg
class ReadArgs {
  lateinit var ref: String
}

/**
 * The library folder through the Storage Access Framework: a tree URI the
 * user picks, with read permission persisted across restarts. Refs are
 * document ids; the provider refuses documents outside the granted tree.
 */
@TauriPlugin
class LibraryFolderPlugin(private val activity: Activity) : Plugin(activity) {
  private val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  private val resolver = activity.contentResolver
  // Listing and copying can take a while: never on the main thread, one at a time.
  private val worker = Executors.newSingleThreadExecutor()
  private val openDir = File(activity.cacheDir, "open").also { dir ->
    // Copies Rust did not get to delete (a crash mid-read).
    worker.execute { dir.listFiles()?.forEach { it.delete() } }
  }

  private fun tree(): Uri? = prefs.getString(TREE, null)?.let(Uri::parse)

  private fun folderResult(): JSObject {
    val ret = JSObject()
    val name = prefs.getString(NAME, null)
    ret.put("folder", if (tree() != null && name != null) JSObject().put("name", name) else JSONObject.NULL)
    return ret
  }

  private fun hasPermission(tree: Uri) =
    resolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission }

  @Command
  fun folder(invoke: Invoke) = invoke.resolve(folderResult())

  @Command
  fun access(invoke: Invoke) {
    val tree = tree()
    val access = when {
      tree == null -> "none"
      hasPermission(tree) -> "granted"
      else -> "prompt"
    }
    invoke.resolve(JSObject().put("access", access))
  }

  @Command
  fun pick(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
      tree()?.let { putExtra(DocumentsContract.EXTRA_INITIAL_URI, it) }
    }
    startActivityForResult(invoke, intent, "picked")
  }

  @ActivityCallback
  fun picked(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) {
      return invoke.resolve(JSObject().put("folder", JSONObject.NULL))
    }
    try {
      resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      // Only one folder: let go of the previous one.
      tree()?.takeIf { it != uri && hasPermission(it) }?.let {
        resolver.releasePersistableUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val rootId = DocumentsContract.getTreeDocumentId(uri)
      val name = displayName(DocumentsContract.buildDocumentUriUsingTree(uri, rootId)) ?: "Folder"
      prefs.edit().putString(TREE, uri.toString()).putString(NAME, name).commit()
      invoke.resolve(folderResult())
    } catch (e: Exception) {
      invoke.reject(e.message ?: "Could not keep access to the folder")
    }
  }

  private fun displayName(doc: Uri): String? =
    resolver.query(doc, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }

  @Command
  fun list(invoke: Invoke) {
    val tree = tree() ?: return invoke.reject("No library folder is chosen")
    worker.execute {
      try {
        invoke.resolve(listTree(tree))
      } catch (e: Exception) {
        invoke.reject("Could not read the library folder: ${e.message}")
      }
    }
  }

  private fun listTree(tree: Uri): JSObject {
    val files = JSArray()
    val skipped = JSArray()
    val columns = arrayOf(
      Document.COLUMN_DOCUMENT_ID,
      Document.COLUMN_DISPLAY_NAME,
      Document.COLUMN_MIME_TYPE,
      Document.COLUMN_SIZE,
      Document.COLUMN_LAST_MODIFIED,
    )
    // Breadth-first over (document id, path relative to the folder).
    val pending = ArrayDeque(listOf(DocumentsContract.getTreeDocumentId(tree) to ""))
    var first = true
    while (pending.isNotEmpty()) {
      val (dirId, rel) = pending.removeFirst()
      val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, dirId)
      val cursor = try {
        resolver.query(children, columns, null, null, null)
      } catch (e: Exception) {
        if (first) throw e
        skipped.put(skip(rel, "Could not open the folder: ${e.message}"))
        continue
      }
      first = false
      cursor?.use {
        while (it.moveToNext()) {
          val id = it.getString(0) ?: continue
          val name = it.getString(1) ?: continue
          if (name.startsWith(".")) continue
          val path = if (rel.isEmpty()) name else "$rel/$name"
          val epub = name.length > 5 && name.endsWith(".epub", ignoreCase = true)
          if (it.getString(2) == Document.MIME_TYPE_DIR) {
            if (epub) skipped.put(skip(path, "An unpacked EPUB folder (as Apple Books keeps them); zip it to read it here"))
            else pending.addLast(id to path)
          } else if (epub) {
            val size = if (it.isNull(3)) 0L else it.getLong(3)
            if (size > MAX_BOOK_BYTES) {
              skipped.put(skip(path, "Larger than 512 MiB"))
              continue
            }
            files.put(
              JSObject()
                .put("ref", id)
                .put("path", path)
                .put("size", size)
                .put("modifiedMs", if (it.isNull(4)) 0L else it.getLong(4)),
            )
          }
        }
      }
    }
    return JSObject().put("files", files).put("skipped", skipped)
  }

  private fun skip(path: String, reason: String) = JSObject().put("path", path).put("reason", reason)

  /** Copies the book into the app's cache; Rust reads that file and deletes it. */
  @Command
  fun read(invoke: Invoke) {
    val tree = tree() ?: return invoke.reject("No library folder is chosen")
    val args = invoke.parseArgs(ReadArgs::class.java)
    worker.execute {
      val out = File(openDir.apply { mkdirs() }, "${UUID.randomUUID()}.epub")
      try {
        val doc = DocumentsContract.buildDocumentUriUsingTree(tree, args.ref)
        val input = resolver.openInputStream(doc) ?: throw IllegalStateException("The file could not be opened")
        input.use { src ->
          out.outputStream().use { dst ->
            val buffer = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
              val n = src.read(buffer)
              if (n < 0) break
              total += n
              if (total > MAX_BOOK_BYTES) throw IllegalStateException("The file is larger than 512 MiB")
              dst.write(buffer, 0, n)
            }
          }
        }
        invoke.resolve(JSObject().put("path", out.absolutePath))
      } catch (e: Exception) {
        out.delete()
        invoke.reject(e.message ?: "The file could not be read")
      }
    }
  }
}
