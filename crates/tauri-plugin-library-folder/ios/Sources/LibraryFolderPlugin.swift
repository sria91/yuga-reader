import Foundation
import SwiftRs
import Tauri
import UIKit
import UniformTypeIdentifiers
import WebKit

/// Larger files are skipped rather than read into memory (MAX_BOOK_BYTES in lib.rs).
private let maxBookBytes: Int64 = 512 * 1024 * 1024
private let bookmarkKey = "yuga.libraryFolder.bookmark"
private let nameKey = "yuga.libraryFolder.name"
private let unpacked = "An unpacked EPUB folder (as Apple Books keeps them); zip it to read it here"

struct ReadArgs: Decodable {
  let ref: String
}

struct FolderInfo: Encodable { let name: String }
struct FolderResult: Encodable { let folder: FolderInfo? }
struct AccessResult: Encodable { let access: String }
struct SourceFile: Encodable {
  let ref: String
  let path: String
  let size: Int64
  let modifiedMs: Int64
}
struct Skipped: Encodable {
  let path: String
  let reason: String
}
struct Listing: Encodable {
  var files: [SourceFile] = []
  var skipped: [Skipped] = []
}
struct CopiedTo: Encodable { let path: String }

private func isEpubName(_ name: String) -> Bool {
  name.count > 5 && name.lowercased().hasSuffix(".epub")
}

/// The library folder as a security-scoped bookmark: the user picks a folder
/// (On My iPhone, iCloud Drive, a file provider) and the bookmark keeps
/// access across launches. Every use is wrapped in start/stop accessing.
class LibraryFolderPlugin: Plugin, UIDocumentPickerDelegate {
  private var pendingPick: Invoke?
  private let queue = DispatchQueue(label: "dev.yuga.library-folder")
  private let defaults = UserDefaults.standard
  private let openDir = FileManager.default.temporaryDirectory.appendingPathComponent("open")

  override init() {
    super.init()
    // Copies Rust did not get to delete (a crash mid-read).
    try? FileManager.default.removeItem(at: openDir)
  }

  private var folderResult: FolderResult {
    guard defaults.data(forKey: bookmarkKey) != nil, let name = defaults.string(forKey: nameKey)
    else { return FolderResult(folder: nil) }
    return FolderResult(folder: FolderInfo(name: name))
  }

  /// The folder's URL, refreshing a stale bookmark. Nil if none or it can't be resolved.
  private func resolveRoot() -> URL? {
    guard let data = defaults.data(forKey: bookmarkKey) else { return nil }
    var stale = false
    guard let url = try? URL(resolvingBookmarkData: data, bookmarkDataIsStale: &stale) else {
      return nil
    }
    if stale, url.startAccessingSecurityScopedResource() {
      defer { url.stopAccessingSecurityScopedResource() }
      if let fresh = try? url.bookmarkData() { defaults.set(fresh, forKey: bookmarkKey) }
    }
    return url
  }

  /// Runs `body` with access to the folder held.
  private func withRoot<T>(_ body: (URL) throws -> T) throws -> T {
    guard let root = resolveRoot() else {
      throw NSError(
        domain: "LibraryFolder", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "No library folder is chosen, or it moved"])
    }
    let started = root.startAccessingSecurityScopedResource()
    defer { if started { root.stopAccessingSecurityScopedResource() } }
    return try body(root)
  }

  @objc public func folder(_ invoke: Invoke) {
    invoke.resolve(folderResult)
  }

  @objc public func access(_ invoke: Invoke) {
    let access: String
    if defaults.data(forKey: bookmarkKey) == nil {
      access = "none"
    } else {
      access = resolveRoot() == nil ? "prompt" : "granted"
    }
    invoke.resolve(AccessResult(access: access))
  }

  @objc public func pick(_ invoke: Invoke) {
    DispatchQueue.main.async {
      guard let presenter = self.manager.viewController else {
        return invoke.reject("No window to show the folder picker in")
      }
      self.pendingPick?.resolve(FolderResult(folder: nil))
      self.pendingPick = invoke
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
      picker.delegate = self
      picker.directoryURL = self.resolveRoot()
      presenter.present(picker, animated: true)
    }
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let invoke = pendingPick else { return }
    pendingPick = nil
    guard let url = urls.first else { return invoke.resolve(FolderResult(folder: nil)) }
    let started = url.startAccessingSecurityScopedResource()
    defer { if started { url.stopAccessingSecurityScopedResource() } }
    do {
      let bookmark = try url.bookmarkData()
      defaults.set(bookmark, forKey: bookmarkKey)
      defaults.set(url.lastPathComponent, forKey: nameKey)
      invoke.resolve(folderResult)
    } catch {
      invoke.reject("Could not keep access to the folder: \(error.localizedDescription)")
    }
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    pendingPick?.resolve(FolderResult(folder: nil))
    pendingPick = nil
  }

  @objc public func list(_ invoke: Invoke) {
    queue.async {
      do {
        invoke.resolve(try self.withRoot(self.listFolder))
      } catch {
        invoke.reject("Could not read the library folder: \(error.localizedDescription)")
      }
    }
  }

  private func listFolder(_ root: URL) throws -> Listing {
    let keys: [URLResourceKey] = [
      .isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey,
      .contentModificationDateKey, .ubiquitousItemDownloadingStatusKey,
    ]
    let rootPath = root.resolvingSymlinksInPath().pathComponents
    var listing = Listing()
    var failed: Error?
    guard
      let walker = FileManager.default.enumerator(
        at: root, includingPropertiesForKeys: keys, options: [],
        errorHandler: { url, error in
          if url == root { failed = error }
          return true
        })
    else { throw CocoaError(.fileReadUnknown) }

    for case let url as URL in walker {
      let parts = Array(url.resolvingSymlinksInPath().pathComponents.dropFirst(rootPath.count))
      let path = parts.joined(separator: "/")
      let name = url.lastPathComponent
      guard let values = try? url.resourceValues(forKeys: Set(keys)) else { continue }
      if values.isSymbolicLink == true {
        continue
      }
      if name.hasPrefix(".") {
        // An iCloud file not on this device yet: ".Name.epub.icloud".
        if name.hasSuffix(".icloud"), isEpubName(String(name.dropFirst().dropLast(7))) {
          try? FileManager.default.startDownloadingUbiquitousItem(at: url)
          let real = (parts.dropLast() + [String(name.dropFirst().dropLast(7))]).joined(separator: "/")
          listing.skipped.append(Skipped(path: real, reason: "Downloading from iCloud; rescan when it’s done"))
        }
        if values.isDirectory == true { walker.skipDescendants() }
        continue
      }
      if values.isDirectory == true {
        if isEpubName(name) {
          listing.skipped.append(Skipped(path: path, reason: unpacked))
          walker.skipDescendants()
        }
        continue
      }
      guard values.isRegularFile == true, isEpubName(name) else { continue }
      if let status = values.ubiquitousItemDownloadingStatus, status == .notDownloaded {
        try? FileManager.default.startDownloadingUbiquitousItem(at: url)
        listing.skipped.append(Skipped(path: path, reason: "Downloading from iCloud; rescan when it’s done"))
        continue
      }
      let size = Int64(values.fileSize ?? 0)
      if size > maxBookBytes {
        listing.skipped.append(Skipped(path: path, reason: "Larger than 512 MiB"))
        continue
      }
      let modified = values.contentModificationDate.map { Int64($0.timeIntervalSince1970 * 1000) } ?? 0
      listing.files.append(SourceFile(ref: path, path: path, size: size, modifiedMs: modified))
    }
    if let failed { throw failed }
    return listing
  }

  /// Copies the book into the app's temporary folder; Rust reads that file and deletes it.
  @objc public func read(_ invoke: Invoke) {
    let args: ReadArgs
    do { args = try invoke.parseArgs(ReadArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    queue.async {
      do {
        let out = try self.withRoot { root in try self.copyBook(root: root, ref: args.ref) }
        invoke.resolve(CopiedTo(path: out.path))
      } catch {
        invoke.reject(error.localizedDescription)
      }
    }
  }

  private func copyBook(root: URL, ref: String) throws -> URL {
    let outside = NSError(
      domain: "LibraryFolder", code: 2,
      userInfo: [NSLocalizedDescriptionKey: "Not a file in the library folder: `\(ref)`"])
    let parts = ref.split(separator: "/", omittingEmptySubsequences: false)
    if ref.isEmpty || parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) {
      throw outside
    }
    let file = parts.reduce(root) { $0.appendingPathComponent(String($1)) }
    // Resolved paths: a symlink in the folder that points out of it is refused too.
    let rootPath = root.resolvingSymlinksInPath().path + "/"
    guard file.resolvingSymlinksInPath().path.hasPrefix(rootPath) else { throw outside }
    let values = try file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
    guard values.isRegularFile == true else { throw outside }
    if Int64(values.fileSize ?? 0) > maxBookBytes {
      throw NSError(
        domain: "LibraryFolder", code: 3,
        userInfo: [NSLocalizedDescriptionKey: "The file is larger than 512 MiB"])
    }

    try FileManager.default.createDirectory(at: openDir, withIntermediateDirectories: true)
    let out = openDir.appendingPathComponent("\(UUID().uuidString).epub")
    // Coordinated: a file provider (iCloud Drive) may need to bring the file down first.
    var coordinationError: NSError?
    var copyError: Error?
    NSFileCoordinator().coordinate(readingItemAt: file, options: [], error: &coordinationError) {
      readable in
      do { try FileManager.default.copyItem(at: readable, to: out) } catch { copyError = error }
    }
    if let error = coordinationError ?? copyError {
      try? FileManager.default.removeItem(at: out)
      throw error
    }
    return out
  }
}

@_cdecl("init_plugin_library_folder")
func initPlugin() -> Plugin {
  return LibraryFolderPlugin()
}
