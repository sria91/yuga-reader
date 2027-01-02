package dev.yuga.libraryfolder

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.os.SystemClock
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
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/** Larger files are skipped rather than read into memory (MAX_BOOK_BYTES in lib.rs). */
private const val MAX_BOOK_BYTES = 512L * 1024 * 1024
/** The folder of sync files in the library folder, and their limit (lib.rs, ADR-0012). */
private const val SYNC_DIR = ".yuga-sync"
private const val MAX_SYNC_FILE_BYTES = 64L * 1024 * 1024
/** No type the provider would add an extension for: names stay as given. */
private const val SYNC_MIME = "application/octet-stream"
private val PLAIN_NAME = Regex("^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$")
private const val NEEDS_WRITE =
  "To sync on this device, choose the library folder again (Change folder) and allow Yuga Reader to change it."
private const val NEEDS_WRITE_TO_DELETE =
  "To delete books on this device, choose the library folder again (Change folder) and allow Yuga Reader to change it."
private const val PREFS = "yuga.library-folder"
private const val TREE = "tree"
private const val NAME = "name"
/**
 * How long a cloud drive may take to start sending a book, or go quiet in the
 * middle of one, before the read gives up: offline, it may never answer. The
 * message starts as NOT_DOWNLOADED in the app's platform/types.ts, so the
 * scan stops waiting on the drive for the rest.
 */
private const val READ_STALL_MS = 20_000L
/**
 * A cloud drive such as Google Drive downloads the whole file before it sends
 * the first byte, so a large book is given this long per byte more to start:
 * 1 MiB a second, the slowest download worth waiting for.
 */
private const val OPEN_MS_PER_BYTE = 1_000.0 / (1024 * 1024)
private const val NOT_DOWNLOADED =
  "Not downloaded yet: the cloud drive didn’t send it in time. Rescan when it’s online"
private const val SCAN_STOPPED = "The scan was stopped"
/** How long a folder's listing may take, and how long to wait for one the provider is still loading. */
private const val LIST_TIMEOUT_MS = 20_000L
private const val LIST_LOADING_MS = 10_000L
/** Books read at once: a cloud drive sends files faster several at a time (READ_AHEAD in library.ts). */
private const val READERS = 3

@InvokeArg
class ReadArgs {
  lateinit var ref: String
  /** A scan's read, which cancelScanReads gives up. */
  var scan: Boolean = false
}

@InvokeArg
class SyncPathArgs {
  lateinit var path: String
}

@InvokeArg
class SyncWriteArgs {
  lateinit var path: String
  lateinit var text: String
}

@InvokeArg
class SyncDeviceArgs {
  lateinit var device: String
}

@InvokeArg
class SyncWriteBytesArgs {
  lateinit var path: String
  /** Base64. */
  lateinit var data: String
}

/** A sync file's path, `<file>.json` or `<folder>/<file>.json`, as its parts (check_sync_path in lib.rs). */
/** A device's cover thumbnails, `<device>/covers/<file>` (COVERS_DIR in lib.rs). */
private const val COVERS_DIR = "covers"
private val COVER_EXTENSIONS = listOf(".jpg", ".png", ".gif", ".webp", ".svg", ".avif")

/** A sync file's path as its parts, checked as `check_sync_path` in lib.rs does. */
private fun syncParts(path: String): List<String> {
  val parts = path.split("/")
  val ok = when (parts.size) {
    1, 2 -> parts.last().endsWith(".json")
    3 -> parts[1] == COVERS_DIR && COVER_EXTENSIONS.any { parts[2].endsWith(it) }
    else -> false
  }
  require(ok && parts.all { PLAIN_NAME.matches(it) }) { "Not a sync file: $path" }
  return parts
}

private fun isCovers(parts: List<String>) = parts.size == 3

/**
 * The library folder through the Storage Access Framework: a tree URI the
 * user picks, with read and write permission persisted across restarts. Refs
 * are document ids; the provider refuses documents outside the granted tree.
 * The only writes are sync files, in the folder's `.yuga-sync` (ADR-0012).
 */
@TauriPlugin
class LibraryFolderPlugin(private val activity: Activity) : Plugin(activity) {
  private val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  private val resolver = activity.contentResolver
  // Listing and sync files can take a while: never on the main thread, one at a time.
  private val worker = Executors.newSingleThreadExecutor()
  // Books are copied on their own threads, a few at once, so a slow download
  // holds up neither the other books nor syncing.
  private val readers = Executors.newFixedThreadPool(READERS)
  /** How to stop each scan read not yet done (cancelScanReads). */
  private val scanReads: MutableSet<() -> Unit> = ConcurrentHashMap.newKeySet()
  // Gives up on reads and listings that stall (a cloud drive offline).
  private val watchdog = Executors.newSingleThreadScheduledExecutor()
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

  /** Folders picked before sync, or from a provider that won't allow it, are read-only. */
  private fun canWrite(tree: Uri) =
    resolver.persistedUriPermissions.any { it.uri == tree && it.isWritePermission }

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
      addFlags(
        Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
          Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
      )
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
      val readWrite = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
      // Write is for sync; a provider that grants only read still lets the books be read.
      if (result.data?.flags?.and(Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0) {
        try {
          resolver.takePersistableUriPermission(uri, readWrite)
        } catch (e: SecurityException) {
          resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      } else {
        resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      // Only one folder: let go of the previous one.
      tree()?.takeIf { it != uri }?.let { old ->
        resolver.persistedUriPermissions.filter { it.uri == old }.forEach { grant ->
          val modes = (if (grant.isReadPermission) Intent.FLAG_GRANT_READ_URI_PERMISSION else 0) or
            (if (grant.isWritePermission) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
          resolver.releasePersistableUriPermission(old, modes)
        }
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
    var incomplete = false
    while (pending.isNotEmpty()) {
      val (dirId, rel) = pending.removeFirst()
      val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, dirId)
      val (cursor, loaded) = try {
        listChildren(children, columns)
      } catch (e: Exception) {
        if (first) throw e
        incomplete = true
        skipped.put(skip(rel, "Could not open the folder: ${e.message}"))
        continue
      }
      first = false
      if (!loaded) {
        incomplete = true
        skipped.put(skip(rel, "The cloud drive hasn’t listed all of this folder yet; rescan when it’s online"))
      }
      cursor?.use {
        while (it.moveToNext()) {
          val id = it.getString(0) ?: continue
          val name = it.getString(1) ?: continue
          if (name.startsWith(".")) continue
          val path = if (rel.isEmpty()) name else "$rel/$name"
          val epub = name.length > 5 && name.endsWith(".epub", ignoreCase = true)
          val pdf = name.length > 4 && name.endsWith(".pdf", ignoreCase = true)
          if (it.getString(2) == Document.MIME_TYPE_DIR) {
            if (epub) skipped.put(skip(path, "An unpacked EPUB folder (as Apple Books keeps them); zip it to read it here"))
            else pending.addLast(id to path)
          } else if (epub || pdf) {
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
    return JSObject().put("files", files).put("skipped", skipped).put("incomplete", incomplete)
  }

  /**
   * A folder's children, and whether the provider had all of them: a cloud
   * drive may answer with what it has cached while it fetches the rest
   * (EXTRA_LOADING), and is asked again for a while; offline, it may not
   * answer at all, and is given up on after LIST_TIMEOUT_MS.
   */
  private fun listChildren(children: Uri, columns: Array<String>): Pair<Cursor?, Boolean> {
    val until = SystemClock.elapsedRealtime() + LIST_LOADING_MS
    while (true) {
      val cancel = CancellationSignal()
      val timer = watchdog.schedule({ cancel.cancel() }, LIST_TIMEOUT_MS, TimeUnit.MILLISECONDS)
      val cursor = try {
        resolver.query(children, columns, null, null, null, cancel)
      } catch (e: android.os.OperationCanceledException) {
        throw IllegalStateException("The cloud drive didn’t answer; it may be offline")
      } finally {
        timer.cancel(false)
      }
      val loading = cursor?.extras?.getBoolean(DocumentsContract.EXTRA_LOADING) == true
      if (!loading) return cursor to true
      if (SystemClock.elapsedRealtime() >= until) return cursor to false
      cursor?.close()
      Thread.sleep(500)
    }
  }

  /** The document's size as its provider lists it, or 0 if it doesn't say. */
  private fun sizeOf(doc: Uri): Long =
    try {
      resolver.query(doc, arrayOf(Document.COLUMN_SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst() && !c.isNull(0)) c.getLong(0).coerceAtLeast(0) else 0L
      } ?: 0L
    } catch (_: Exception) {
      0L
    }

  private fun skip(path: String, reason: String) = JSObject().put("path", path).put("reason", reason)

  /**
   * Copies the book into the app's cache; Rust reads that file and deletes it.
   * A cloud drive that stops sending it for READ_STALL_MS (offline, say) is
   * given up on, with NOT_DOWNLOADED. A scan's read (`scan`) is given up on,
   * too, when the scan stops (cancelScanReads), waiting or downloading.
   */
  @Command
  fun read(invoke: Invoke) {
    val tree = tree() ?: return invoke.reject("No library folder is chosen")
    val args = invoke.parseArgs(ReadArgs::class.java)
    val cancel = CancellationSignal()
    val file = AtomicReference<ParcelFileDescriptor?>(null)
    val stopped = AtomicBoolean(false)
    val stop = {
      if (!stopped.getAndSet(true)) {
        cancel.cancel()
        // Unblocks a read waiting on the drive.
        try { file.get()?.close() } catch (_: Exception) {}
      }
    }
    if (args.scan) scanReads.add(stop)
    readers.execute {
      // Named for no format: the book may be an EPUB or a PDF.
      val out = File(openDir.apply { mkdirs() }, "${UUID.randomUUID()}.book")
      val lastProgress = AtomicLong(SystemClock.elapsedRealtime())
      val stalled = AtomicBoolean(false)
      var check: java.util.concurrent.ScheduledFuture<*>? = null
      try {
        // Stopped while waiting its turn: never started.
        if (stopped.get()) throw IllegalStateException(SCAN_STOPPED)
        val doc = DocumentsContract.buildDocumentUriUsingTree(tree, args.ref)
        // Until the drive sends the first byte, it may be downloading all of it.
        val openAllowance = READ_STALL_MS + (sizeOf(doc) * OPEN_MS_PER_BYTE).toLong()
        val started = AtomicBoolean(false)
        check = watchdog.scheduleWithFixedDelay({
          val allowed = if (started.get()) READ_STALL_MS else openAllowance
          if (SystemClock.elapsedRealtime() - lastProgress.get() >= allowed && !stalled.getAndSet(true)) stop()
        }, 1, 1, TimeUnit.SECONDS)
        val opened = resolver.openFileDescriptor(doc, "r", cancel)
          ?: throw IllegalStateException("The file could not be opened")
        file.set(opened)
        // Stopped as it opened: closed here, as the stop found nothing to close.
        if (stopped.get()) opened.close()
        lastProgress.set(SystemClock.elapsedRealtime())
        ParcelFileDescriptor.AutoCloseInputStream(opened).use { src ->
          out.outputStream().use { dst ->
            val buffer = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
              val n = src.read(buffer)
              if (n < 0) break
              lastProgress.set(SystemClock.elapsedRealtime())
              started.set(true)
              total += n
              if (total > MAX_BOOK_BYTES) throw IllegalStateException("The file is larger than 512 MiB")
              dst.write(buffer, 0, n)
            }
          }
        }
        if (stopped.get()) throw IllegalStateException(if (stalled.get()) NOT_DOWNLOADED else SCAN_STOPPED)
        invoke.resolve(JSObject().put("path", out.absolutePath))
      } catch (e: Exception) {
        out.delete()
        invoke.reject(
          when {
            stalled.get() -> NOT_DOWNLOADED
            stopped.get() -> SCAN_STOPPED
            else -> e.message ?: "The file could not be read"
          },
        )
      } finally {
        check?.cancel(false)
        scanReads.remove(stop)
      }
    }
  }

  /** Gives up the scan's reads, waiting or under way: the scan was stopped. */
  @Command
  fun cancelScanReads(invoke: Invoke) {
    for (stop in scanReads.toList()) stop()
    invoke.resolve()
  }

  // --- Sync files ---------------------------------------------------------------

  /** Runs `body` on the worker with the folder, which must be writable for `write`. */
  private fun withSyncTree(invoke: Invoke, write: Boolean = true, body: (Uri) -> Unit) {
    val tree = tree() ?: return invoke.reject("No library folder is chosen")
    if (write && !canWrite(tree)) return invoke.reject(NEEDS_WRITE)
    worker.execute {
      try {
        body(tree)
      } catch (e: MissingSyncFile) {
        // Not there, as asked: the folders found stand.
        invoke.reject(e.message)
      } catch (e: Exception) {
        // A folder or file moved or emptied elsewhere: found afresh next time.
        forgetSyncIds()
        invoke.reject(e.message ?: "The sync files could not be used")
      }
    }
  }

  private class Child(val id: String, val dir: Boolean, val size: Long)

  /** A sync file that isn't there: an answer, not a sign that the folders found are stale. */
  private class MissingSyncFile(path: String) : IllegalStateException("No sync file $path")

  /** The documents in a folder, by name. */
  private fun children(tree: Uri, dirId: String): Map<String, Child> {
    val columns = arrayOf(
      Document.COLUMN_DOCUMENT_ID,
      Document.COLUMN_DISPLAY_NAME,
      Document.COLUMN_MIME_TYPE,
      Document.COLUMN_SIZE,
    )
    val found = mutableMapOf<String, Child>()
    // A folder that can't be listed is an error, never empty: a device that saw none of its own
    // files would start its numbering over and write over them. So is one a cloud drive is still
    // listing (Google Drive, on a device it hasn't cached the folder on yet): a device that saw no
    // other devices' files would start a library of its own instead of copying theirs, and one
    // that didn't see a folder would make a second of that name.
    val (cursor, loaded) = listChildren(DocumentsContract.buildChildDocumentsUriUsingTree(tree, dirId), columns)
    if (cursor == null) throw IllegalStateException("Could not list the sync files")
    if (!loaded) {
      cursor.close()
      throw IllegalStateException("The cloud drive is still listing the library folder. Try again in a moment.")
    }
    cursor.use {
      while (it.moveToNext()) {
        val id = it.getString(0) ?: continue
        val name = it.getString(1) ?: continue
        found[name] = Child(id, it.getString(2) == Document.MIME_TYPE_DIR, if (it.isNull(3)) 0L else it.getLong(3))
      }
    }
    return found
  }

  /**
   * The covers folders' listings, by tree and folder: only this device writes its covers, and
   * listing thousands of them for every cover read would be slow.
   */
  private val coverListings = java.util.concurrent.ConcurrentHashMap<String, MutableMap<String, Child>>()

  /** The documents in the folder holding a sync file, cached for covers folders. */
  private fun filesIn(tree: Uri, dirId: String, parts: List<String>): MutableMap<String, Child> {
    if (!isCovers(parts)) return children(tree, dirId).toMutableMap()
    return coverListings.getOrPut("$tree\n$dirId") {
      java.util.Collections.synchronizedMap(children(tree, dirId).toMutableMap())
    }
  }

  /** Deletes a document; a provider that says no is an error, not a success. */
  private fun delete(doc: Uri) {
    if (!DocumentsContract.deleteDocument(resolver, doc)) throw IllegalStateException("Could not remove a sync file")
  }

  /** The folder `name` in `parentId`, made if `create`; null if there is none. */
  private fun folderIn(tree: Uri, parentId: String, name: String, create: Boolean): String? {
    children(tree, parentId)[name]?.let { return if (it.dir) it.id else throw IllegalStateException("$name is not a folder") }
    if (!create) return null
    val parent = DocumentsContract.buildDocumentUriUsingTree(tree, parentId)
    val made = DocumentsContract.createDocument(resolver, parent, Document.MIME_TYPE_DIR, name)
      ?: throw IllegalStateException("Could not make the folder $name")
    return DocumentsContract.getDocumentId(made)
  }

  /** The folder a sync file is in (`.yuga-sync`, or a device's folder in it); null if there is none. */
  private fun syncFolder(tree: Uri, parts: List<String>, create: Boolean): String? {
    if (isCovers(parts)) {
      val key = "$tree\n${parts[0]}"
      coverFolders[key]?.let { return it }
      return findSyncFolder(tree, parts, create)?.also { coverFolders[key] = it }
    }
    return findSyncFolder(tree, parts, create)
  }

  /** Covers folders' ids, by tree and device: found once, as their listings are (`filesIn`). */
  private val coverFolders = java.util.concurrent.ConcurrentHashMap<String, String>()

  private fun findSyncFolder(tree: Uri, parts: List<String>, create: Boolean): String? {
    var dir = syncBase(tree, create) ?: return null
    parts.dropLast(1).firstOrNull()?.let { device ->
      val key = "$tree\n$device"
      dir = syncDirs[key] ?: (folderIn(tree, dir, device, create) ?: return null).also { syncDirs[key] = it }
      for (part in parts.drop(1).dropLast(1)) dir = folderIn(tree, dir, part, create) ?: return null
    }
    return dir
  }

  /**
   * `.yuga-sync` and the device folders in it, by tree, found once: finding
   * them lists the library folder, which on a cloud drive (hundreds of author
   * folders in Google Drive) takes seconds a time, and opening the library
   * reads a file after file from them.
   */
  private val syncDirs = java.util.concurrent.ConcurrentHashMap<String, String>()

  /** Each sync file's document, by tree and path, from the last `syncList`: read without listing again. */
  private val syncIds = java.util.concurrent.ConcurrentHashMap<String, Child>()

  private fun syncBase(tree: Uri, create: Boolean): String? {
    val key = "$tree\n"
    // Still there under its name (renamed or gone, it is found afresh): one document, not a listing.
    syncDirs[key]?.let { if (nameOf(tree, it) == SYNC_DIR) return it else forgetSyncIds() }
    return folderIn(tree, DocumentsContract.getTreeDocumentId(tree), SYNC_DIR, create)?.also { syncDirs[key] = it }
  }

  /** A document's name, or null if it is gone. */
  private fun nameOf(tree: Uri, id: String): String? = try {
    resolver.query(
      DocumentsContract.buildDocumentUriUsingTree(tree, id),
      arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null,
    )?.use { if (it.moveToFirst()) it.getString(0) else null }
  } catch (_: Exception) {
    null
  }

  private fun forgetSyncIds() {
    syncDirs.clear()
    syncIds.clear()
    coverFolders.clear()
    coverListings.clear()
  }

  @Command
  fun syncList(invoke: Invoke) = withSyncTree(invoke) { tree ->
    val files = JSArray()
    val base = syncBase(tree, false)
    if (base != null) {
      val entries = mutableListOf<Pair<String, Long>>()
      val ids = mutableMapOf<String, Child>()
      // Device folders as listed now: one deleted elsewhere isn't written through again.
      syncDirs.keys.removeAll { it.startsWith("$tree\n") && it != "$tree\n" }
      for ((name, child) in children(tree, base)) {
        // Hidden names are writes in progress.
        if (!PLAIN_NAME.matches(name)) continue
        if (child.dir) {
          syncDirs["$tree\n$name"] = child.id
          for ((file, inner) in children(tree, child.id)) {
            if (!inner.dir && PLAIN_NAME.matches(file) && file.endsWith(".json")) {
              entries.add("$name/$file" to inner.size)
              ids["$tree\n$name/$file"] = inner
            }
          }
        } else if (name.endsWith(".json")) {
          entries.add(name to child.size)
          ids["$tree\n$name"] = child
        }
      }
      syncIds.keys.removeAll { it.startsWith("$tree\n") }
      syncIds.putAll(ids)
      entries.sortedBy { it.first }.forEach { (path, size) -> files.put(JSObject().put("path", path).put("size", size)) }
    }
    invoke.resolve(JSObject().put("files", files))
  }

  private fun readSyncBytes(tree: Uri, path: String): ByteArray {
    val parts = syncParts(path)
    // Listed just now, most likely: read by its id, and look it up again only if that fails.
    syncIds["$tree\n$path"]?.let { known ->
      try {
        // Still the file of that name: renamed, it would be read as the wrong change range.
        if (nameOf(tree, known.id) != parts.last()) throw IllegalStateException("Moved: $path")
        return readSyncDoc(tree, path, known)
      } catch (_: Exception) {
        syncIds.remove("$tree\n$path")
      }
    }
    val dir = syncFolder(tree, parts, false) ?: throw MissingSyncFile(path)
    fun find() = filesIn(tree, dir, parts)[parts.last()]?.takeIf { !it.dir }
    var file = find()
    if (file == null && isCovers(parts)) {
      // A covers folder's listing is kept: another device may have added to it since, or the
      // provider listed only part of it then (Google Drive lists a large folder in parts).
      coverListings.remove("$tree\n$dir")
      file = find()
    }
    return readSyncDoc(tree, path, file ?: throw MissingSyncFile(path))
  }

  private fun readSyncDoc(tree: Uri, path: String, file: Child): ByteArray {
    if (file.size > MAX_SYNC_FILE_BYTES) throw IllegalStateException("Sync file too large: $path")
    val doc = DocumentsContract.buildDocumentUriUsingTree(tree, file.id)
    return (resolver.openInputStream(doc) ?: throw IllegalStateException("Could not open $path"))
      .use { input ->
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          if (out.size() + n > MAX_SYNC_FILE_BYTES) throw IllegalStateException("Sync file too large: $path")
          out.write(buffer, 0, n)
        }
        out.toByteArray()
      }
  }

  @Command
  fun syncRead(invoke: Invoke) {
    val args = invoke.parseArgs(SyncPathArgs::class.java)
    withSyncTree(invoke, write = false) { tree ->
      val bytes = readSyncBytes(tree, args.path)
      // Strict: a file with broken text is left unread, like one still downloading.
      val text = try {
        Charsets.UTF_8.newDecoder()
          .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
          .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
          .decode(java.nio.ByteBuffer.wrap(bytes))
          .toString()
      } catch (e: java.nio.charset.CharacterCodingException) {
        throw IllegalStateException("Sync file is not text yet: ${args.path}")
      }
      invoke.resolve(JSObject().put("text", text))
    }
  }

  /** A sync file's bytes, as base64: plugin calls carry JSON (mobile.rs). */
  @Command
  fun syncReadBytes(invoke: Invoke) {
    val args = invoke.parseArgs(SyncPathArgs::class.java)
    withSyncTree(invoke, write = false) { tree ->
      val bytes = readSyncBytes(tree, args.path)
      invoke.resolve(JSObject().put("data", android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)))
    }
  }

  /**
   * Writes the file whole: under a hidden name first, then renamed, so other
   * devices never see part of it. A provider that can't rename gets the file
   * written in place; readers wait for a file that doesn't parse yet.
   */
  private fun writeSyncBytes(tree: Uri, path: String, bytes: ByteArray) {
    val parts = syncParts(path)
    // Written anew, under a new id.
    syncIds.remove("$tree\n$path")
    val name = parts.last()
    if (bytes.size > MAX_SYNC_FILE_BYTES) throw IllegalStateException("Sync file too large: $path")
    val dirId = syncFolder(tree, parts, true)!!
    val dir = DocumentsContract.buildDocumentUriUsingTree(tree, dirId)
    val existing = filesIn(tree, dirId, parts)
    fun doc(child: Child) = DocumentsContract.buildDocumentUriUsingTree(tree, child.id)
    fun put(doc: Uri) {
      (resolver.openOutputStream(doc, "wt") ?: throw IllegalStateException("Could not write $path"))
        .use { it.write(bytes) }
    }
    val partialName = ".$name.partial"
    existing.remove(partialName)?.let { runCatching { delete(doc(it)) } }
    val partial = DocumentsContract.createDocument(resolver, dir, SYNC_MIME, partialName)
      ?: throw IllegalStateException("Could not write $path")
    try {
      put(partial)
    } catch (e: Exception) {
      runCatching { delete(partial) }
      throw e
    }
    // Complete: now it takes the name. A file missing for a moment is waited for; part of one is not.
    existing.remove(name)?.takeIf { !it.dir }?.let { delete(doc(it)) }
    var written = try {
      DocumentsContract.renameDocument(resolver, partial, name)
    } catch (e: Exception) {
      null
    }
    if (written == null) {
      // A provider that can't rename: written under its name, and taken away again if that fails.
      runCatching { delete(partial) }
      val file = DocumentsContract.createDocument(resolver, dir, SYNC_MIME, name)
        ?: throw IllegalStateException("Could not write $path")
      try {
        put(file)
      } catch (e: Exception) {
        runCatching { delete(file) }
        throw e
      }
      written = file
    }
    existing[name] = Child(DocumentsContract.getDocumentId(written), false, bytes.size.toLong())
  }

  @Command
  fun syncWrite(invoke: Invoke) {
    val args = invoke.parseArgs(SyncWriteArgs::class.java)
    withSyncTree(invoke) { tree ->
      writeSyncBytes(tree, args.path, args.text.toByteArray(Charsets.UTF_8))
      invoke.resolve()
    }
  }

  @Command
  fun syncWriteBytes(invoke: Invoke) {
    val args = invoke.parseArgs(SyncWriteBytesArgs::class.java)
    withSyncTree(invoke) { tree ->
      val bytes = try {
        android.util.Base64.decode(args.data, android.util.Base64.NO_WRAP)
      } catch (e: IllegalArgumentException) {
        throw IllegalStateException("Not base64: ${args.path}")
      }
      writeSyncBytes(tree, args.path, bytes)
      invoke.resolve()
    }
  }

  /** The names of a device's cover thumbnails; none if it has no covers folder. */
  @Command
  fun syncListCovers(invoke: Invoke) {
    val args = invoke.parseArgs(SyncDeviceArgs::class.java)
    withSyncTree(invoke, write = false) { tree ->
      require(PLAIN_NAME.matches(args.device)) { "Not a device: ${args.device}" }
      val names = JSArray()
      val dir = findSyncFolder(tree, listOf(args.device, COVERS_DIR, "x.jpg"), false)
      if (dir != null) {
        children(tree, dir).filter { (name, child) ->
          !child.dir && runCatching { syncParts("${args.device}/$COVERS_DIR/$name") }.isSuccess
        }.keys.sorted().forEach { names.put(it) }
      }
      invoke.resolve(JSObject().put("names", names))
    }
  }

  /** Removes a device's whole folder in `.yuga-sync`; one already gone is fine. */
  @Command
  fun syncRemoveDevice(invoke: Invoke) {
    val args = invoke.parseArgs(SyncDeviceArgs::class.java)
    withSyncTree(invoke) { tree ->
      require(PLAIN_NAME.matches(args.device)) { "Not a device: ${args.device}" }
      val base = syncBase(tree, false)
      val dir = base?.let { children(tree, it)[args.device] }?.takeIf { it.dir }
      // Providers delete a folder with everything in it.
      if (dir != null) delete(DocumentsContract.buildDocumentUriUsingTree(tree, dir.id))
      forgetSyncIds()
      invoke.resolve()
    }
  }

  /** Removes a sync file; one already gone is fine. */
  @Command
  fun syncRemove(invoke: Invoke) {
    val args = invoke.parseArgs(SyncPathArgs::class.java)
    withSyncTree(invoke) { tree ->
      val parts = syncParts(args.path)
      val dir = syncFolder(tree, parts, false)
      val files = dir?.let { filesIn(tree, it, parts) }
      val file = files?.get(parts.last())?.takeIf { !it.dir }
      if (file != null) {
        delete(DocumentsContract.buildDocumentUriUsingTree(tree, file.id))
        files.remove(parts.last())
      }
      syncIds.remove("$tree\n${args.path}")
      invoke.resolve()
    }
  }

  /**
   * Deletes a book from the folder for good (a removed book the user asked to
   * delete): only an EPUB file in the folder's tree, never a folder or a sync
   * file. A file already gone counts as deleted.
   */
  @Command
  fun deleteBook(invoke: Invoke) {
    val tree = tree() ?: return invoke.reject("No library folder is chosen")
    if (!canWrite(tree)) return invoke.reject(NEEDS_WRITE_TO_DELETE)
    val args = invoke.parseArgs(ReadArgs::class.java)
    worker.execute {
      try {
        // A document of the tree only: the provider refuses ids outside it.
        val doc = DocumentsContract.buildDocumentUriUsingTree(tree, args.ref)
        val columns = arrayOf(Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
        val found = try {
          resolver.query(doc, columns, null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) to c.getString(1) else null
          }
        } catch (_: java.io.FileNotFoundException) {
          null
        }
        if (found == null) return@execute invoke.resolve()
        val (name, mime) = found
        val book = name.lowercase().let { it.endsWith(".epub") || it.endsWith(".pdf") }
        if (mime == Document.MIME_TYPE_DIR || name.startsWith(".") || !book)
          throw IllegalStateException("Not a book in the library folder")
        if (!DocumentsContract.deleteDocument(resolver, doc)) throw IllegalStateException("Could not delete the book")
        invoke.resolve()
      } catch (e: Exception) {
        invoke.reject(e.message ?: "Could not delete the book")
      }
    }
  }
}
