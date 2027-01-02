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
/// How long a file provider may take to bring a book down before the read
/// gives up: offline, it may never. The message starts as NOT_DOWNLOADED in
/// the app's platform/types.ts, so the scan stops waiting on it for the rest.
private let readTimeout: TimeInterval = 20
/// A file provider brings the whole file down before it can be read, so a large
/// book is given this long per byte more: 1 MiB a second, the slowest worth waiting for.
private let secondsPerByte: TimeInterval = 1.0 / (1024 * 1024)
private let notDownloaded =
  "Not downloaded yet: the cloud drive didn’t send it in time. Rescan when it’s online"

struct ReadArgs: Decodable {
  let ref: String
  /// A scan's read, which cancelScanReads gives up.
  let scan: Bool?
}

private let scanStopped = "The scan was stopped"

/// How to give up one read: stopping cancels its file coordination, waiting or
/// bringing the file down (cancelScanReads).
final class ReadStop {
  private let lock = NSLock()
  private var coordinator: NSFileCoordinator?
  private(set) var stopped = false

  /// Called with the read's coordinator; false if stopped already.
  func coordinating(_ c: NSFileCoordinator) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    coordinator = c
    return !stopped
  }

  func stop() {
    lock.lock()
    stopped = true
    let c = coordinator
    lock.unlock()
    c?.cancel()
  }

  var isStopped: Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopped
  }
}

/// The folder of sync files in the library folder, and their limit (lib.rs, ADR-0012).
private let syncDir = ".yuga-sync"
private let maxSyncFileBytes = 64 * 1024 * 1024

struct SyncPathArgs: Decodable { let path: String }
struct SyncWriteArgs: Decodable {
  let path: String
  let text: String
}
struct SyncFileInfo: Encodable {
  let path: String
  let size: Int64
}
struct SyncListing: Encodable { let files: [SyncFileInfo] }
struct SyncText: Encodable { let text: String }
/// Binary crosses as base64: plugin calls carry JSON (mobile.rs).
struct SyncWriteBytesArgs: Decodable {
  let path: String
  let data: String
}
struct SyncData: Encodable { let data: String }
struct SyncDeviceArgs: Decodable { let device: String }
struct CoverNames: Encodable { let names: [String] }

/// A plain name: letters, digits, `-`, `_` and `.`, not starting with `.`.
private func isPlainName(_ name: String) -> Bool {
  guard !name.isEmpty, name.count <= 128, !name.hasPrefix(".") else { return false }
  return name.unicodeScalars.allSatisfy {
    ("a"..."z").contains($0) || ("A"..."Z").contains($0) || ("0"..."9").contains($0)
      || $0 == "-" || $0 == "_" || $0 == "."
  }
}

private func syncError(_ message: String) -> NSError {
  NSError(domain: "LibraryFolder", code: 4, userInfo: [NSLocalizedDescriptionKey: message])
}

/// A device's cover thumbnails, `<device>/covers/<file>` (COVERS_DIR in lib.rs).
private let coversDir = "covers"
private let coverExtensions = [".jpg", ".png", ".gif", ".webp", ".svg", ".avif"]

/// A sync file's path as its parts, checked as `check_sync_path` in lib.rs does:
/// `<file>.json`, `<folder>/<file>.json` or `<folder>/covers/<file>.<image>`.
private func syncParts(_ path: String) throws -> [String] {
  let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
  let ok: Bool
  switch parts.count {
  case 1, 2: ok = parts.last!.hasSuffix(".json")
  case 3: ok = parts[1] == coversDir && coverExtensions.contains { parts[2].hasSuffix($0) }
  default: ok = false
  }
  guard ok, parts.allSatisfy(isPlainName) else { throw syncError("Not a sync file: \(path)") }
  return parts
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
  /// Some folder couldn't be listed: books not listed may still be there.
  var incomplete = false
}
struct CopiedTo: Encodable { let path: String }

private func isEpubName(_ name: String) -> Bool {
  name.count > 5 && name.lowercased().hasSuffix(".epub")
}

/// A book the library reads: an EPUB or a PDF.
private func isBookName(_ name: String) -> Bool {
  isEpubName(name) || (name.count > 4 && name.lowercased().hasSuffix(".pdf"))
}

/// The library folder as a security-scoped bookmark: the user picks a folder
/// (On My iPhone, iCloud Drive, a file provider) and the bookmark keeps
/// access across launches. Every use is wrapped in start/stop accessing.
class LibraryFolderPlugin: Plugin, UIDocumentPickerDelegate {
  private var pendingPick: Invoke?
  private let queue = DispatchQueue(label: "dev.yuga.library-folder")
  /// Books are copied apart from the listing and sync files, a few at once (the
  /// scan asks for three): a file provider brings them down faster that way.
  private let readQueue = DispatchQueue(label: "dev.yuga.library-folder.read", attributes: .concurrent)
  /// The scan's reads not yet done, to give up when it stops.
  private var scanReads: [ObjectIdentifier: ReadStop] = [:]
  private let scanReadsLock = NSLock()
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
    var unlisted: [Skipped] = []
    guard
      let walker = FileManager.default.enumerator(
        at: root, includingPropertiesForKeys: keys, options: [],
        errorHandler: { url, error in
          if url == root {
            failed = error
          } else {
            let path = Array(url.resolvingSymlinksInPath().pathComponents.dropFirst(rootPath.count))
              .joined(separator: "/")
            unlisted.append(
              Skipped(path: path, reason: "Could not open the folder: \(error.localizedDescription)"))
          }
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
        if name.hasSuffix(".icloud"), isBookName(String(name.dropFirst().dropLast(7))) {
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
      guard values.isRegularFile == true, isBookName(name) else { continue }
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
    if !unlisted.isEmpty {
      listing.incomplete = true
      listing.skipped.append(contentsOf: unlisted)
    }
    return listing
  }

  /// Copies the book into the app's temporary folder; Rust reads that file and deletes it.
  @objc public func read(_ invoke: Invoke) {
    let args: ReadArgs
    do { args = try invoke.parseArgs(ReadArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    let stop = ReadStop()
    let scan = args.scan == true
    if scan { setScanRead(stop, stop) }
    readQueue.async {
      defer {
        if scan { self.setScanRead(stop, nil) }
      }
      do {
        if stop.isStopped { throw NSError(domain: "LibraryFolder", code: 5, userInfo: [NSLocalizedDescriptionKey: scanStopped]) }
        let out = try self.withRoot { root in try self.copyBook(root: root, ref: args.ref, stop: stop) }
        invoke.resolve(CopiedTo(path: out.path))
      } catch {
        invoke.reject(stop.isStopped ? scanStopped : error.localizedDescription)
      }
    }
  }

  private func setScanRead(_ key: ReadStop, _ value: ReadStop?) {
    scanReadsLock.lock()
    scanReads[ObjectIdentifier(key)] = value
    scanReadsLock.unlock()
  }

  /// Gives up the scan's reads, waiting or under way: the scan was stopped.
  @objc public func cancelScanReads(_ invoke: Invoke) {
    scanReadsLock.lock()
    let reads = Array(scanReads.values)
    scanReadsLock.unlock()
    for read in reads { read.stop() }
    invoke.resolve()
  }

  private func copyBook(root: URL, ref: String, stop: ReadStop) throws -> URL {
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
    let values = try file.resourceValues(forKeys: [
      .isRegularFileKey, .fileSizeKey, .ubiquitousItemDownloadingStatusKey,
    ])
    guard values.isRegularFile == true else { throw outside }
    if values.ubiquitousItemDownloadingStatus == .notDownloaded {
      try? FileManager.default.startDownloadingUbiquitousItem(at: file)
      throw NSError(
        domain: "LibraryFolder", code: 4, userInfo: [NSLocalizedDescriptionKey: notDownloaded])
    }
    if Int64(values.fileSize ?? 0) > maxBookBytes {
      throw NSError(
        domain: "LibraryFolder", code: 3,
        userInfo: [NSLocalizedDescriptionKey: "The file is larger than 512 MiB"])
    }

    try FileManager.default.createDirectory(at: openDir, withIntermediateDirectories: true)
    // Named for no format: the book may be an EPUB or a PDF.
    let out = openDir.appendingPathComponent("\(UUID().uuidString).book")
    // Coordinated: a file provider (iCloud Drive) may need to bring the file down
    // first; one that hasn't within readTimeout, and a second per MiB (offline,
    // say), is given up on.
    var coordinationError: NSError?
    var copyError: Error?
    let coordinator = NSFileCoordinator()
    guard stop.coordinating(coordinator) else {
      throw NSError(domain: "LibraryFolder", code: 5, userInfo: [NSLocalizedDescriptionKey: scanStopped])
    }
    let lock = NSLock()
    var started = false
    var timedOut = false
    let allowance = readTimeout + TimeInterval(values.fileSize ?? 0) * secondsPerByte
    DispatchQueue.global().asyncAfter(deadline: .now() + allowance) {
      lock.lock()
      defer { lock.unlock() }
      if !started {
        timedOut = true
        coordinator.cancel()
      }
    }
    coordinator.coordinate(readingItemAt: file, options: [], error: &coordinationError) {
      readable in
      lock.lock()
      let go = !timedOut
      started = go
      lock.unlock()
      guard go, !stop.isStopped else { return }
      do { try FileManager.default.copyItem(at: readable, to: out) } catch { copyError = error }
    }
    lock.lock()
    let gaveUp = timedOut
    lock.unlock()
    if stop.isStopped {
      try? FileManager.default.removeItem(at: out)
      throw NSError(domain: "LibraryFolder", code: 5, userInfo: [NSLocalizedDescriptionKey: scanStopped])
    }
    if gaveUp || coordinationError != nil || copyError != nil {
      try? FileManager.default.removeItem(at: out)
      if gaveUp {
        throw NSError(
          domain: "LibraryFolder", code: 4, userInfo: [NSLocalizedDescriptionKey: notDownloaded])
      }
      throw (coordinationError ?? copyError)!
    }
    return out
  }

  // MARK: Sync files

  /// Runs `body` on the queue with the folder's `.yuga-sync`, which may not exist yet.
  private func withSyncDir<T: Encodable>(_ invoke: Invoke, _ body: @escaping (URL) throws -> T) {
    queue.async {
      do {
        let result = try self.withRoot { root -> T in
          let base = root.appendingPathComponent(syncDir, isDirectory: true)
          try self.refuseLink(base)
          return try body(base)
        }
        invoke.resolve(result)
      } catch {
        invoke.reject(error.localizedDescription)
      }
    }
  }

  /// A `.yuga-sync`, or a folder in it, that is a symlink could point anywhere.
  private func refuseLink(_ url: URL) throws {
    if (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]))?.isSymbolicLink == true {
      throw syncError("Not a folder in the library folder: \(url.lastPathComponent)")
    }
  }

  /// The file at `path` in `base`, its folders checked.
  private func syncFile(_ base: URL, _ path: String) throws -> URL {
    let parts = try syncParts(path)
    var url = base
    for part in parts.dropLast() {
      url.appendPathComponent(part, isDirectory: true)
      try refuseLink(url)
    }
    return url.appendingPathComponent(parts.last!)
  }

  private func coordinated(writing url: URL, options: NSFileCoordinator.WritingOptions, _ body: (URL) throws -> Void) throws {
    var coordinationError: NSError?
    var bodyError: Error?
    NSFileCoordinator().coordinate(writingItemAt: url, options: options, error: &coordinationError) { at in
      do { try body(at) } catch { bodyError = error }
    }
    if let error = coordinationError ?? bodyError { throw error }
  }

  @objc public func syncList(_ invoke: Invoke) {
    withSyncDir(invoke) { base -> SyncListing in
      let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]
      let fm = FileManager.default
      // No sync files yet is an empty list; a folder that can't be listed is an error, or the
      // device would start its numbering over and write over its own files.
      guard fm.fileExists(atPath: base.path) else { return SyncListing(files: []) }
      let top = try fm.contentsOfDirectory(at: base, includingPropertiesForKeys: keys)
      var files: [SyncFileInfo] = []
      /// A file, or an iCloud placeholder (".name.icloud") to bring down for the next sync.
      func visit(_ url: URL, _ prefix: String) {
        let name = url.lastPathComponent
        if name.hasPrefix("."), name.hasSuffix(".icloud") {
          let real = String(name.dropFirst().dropLast(7))
          if isPlainName(real), real.hasSuffix(".json") {
            try? fm.startDownloadingUbiquitousItem(at: url)
          }
          return
        }
        guard isPlainName(name), name.hasSuffix(".json") else { return }
        // Listed even when its details can't be read: a file left out could be written over.
        let values = try? url.resourceValues(forKeys: Set(keys))
        if values?.isDirectory == true || values?.isSymbolicLink == true { return }
        files.append(SyncFileInfo(path: prefix + name, size: Int64(values?.fileSize ?? 0)))
      }
      for url in top {
        let name = url.lastPathComponent
        let values = try? url.resourceValues(forKeys: Set(keys))
        if values?.isDirectory == true {
          guard isPlainName(name), values?.isSymbolicLink != true else { continue }
          let inner = try fm.contentsOfDirectory(at: url, includingPropertiesForKeys: keys)
          for file in inner { visit(file, name + "/") }
        } else {
          visit(url, "")
        }
      }
      return SyncListing(files: files.sorted { $0.path < $1.path })
    }
  }

  /// A sync file's bytes, read coordinated: a file provider (iCloud Drive) may need to bring it down first.
  private func readSyncData(_ base: URL, _ path: String) throws -> Data {
    let file = try syncFile(base, path)
    var coordinationError: NSError?
    var result: Result<Data, Error> = .failure(syncError("No sync file \(path)"))
    NSFileCoordinator().coordinate(readingItemAt: file, options: [], error: &coordinationError) { at in
      result = Result {
        let values = try at.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true else {
          throw syncError("No sync file \(path)")
        }
        if (values.fileSize ?? 0) > maxSyncFileBytes { throw syncError("Sync file too large: \(path)") }
        // Read at most the limit, whatever size the provider reported.
        let handle = try FileHandle(forReadingFrom: at)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: maxSyncFileBytes + 1) ?? Data()
        if data.count > maxSyncFileBytes { throw syncError("Sync file too large: \(path)") }
        return data
      }
    }
    if let coordinationError { throw coordinationError }
    return try result.get()
  }

  /// Writes the file whole: atomically, so other devices never see part of it.
  private func writeSyncData(_ base: URL, _ path: String, _ data: Data) throws {
    let file = try syncFile(base, path)
    if data.count > maxSyncFileBytes { throw syncError("Sync file too large: \(path)") }
    try FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try refuseLink(base)
    try coordinated(writing: file, options: .forReplacing) { at in
      try data.write(to: at, options: .atomic)
    }
  }

  @objc public func syncRead(_ invoke: Invoke) {
    let args: SyncPathArgs
    do { args = try invoke.parseArgs(SyncPathArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    withSyncDir(invoke) { base -> SyncText in
      let data = try self.readSyncData(base, args.path)
      // Strict: a file with broken text is left unread, like one still downloading.
      guard let text = String(data: data, encoding: .utf8) else {
        throw syncError("Sync file is not text yet: \(args.path)")
      }
      return SyncText(text: text)
    }
  }

  @objc public func syncReadBytes(_ invoke: Invoke) {
    let args: SyncPathArgs
    do { args = try invoke.parseArgs(SyncPathArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    withSyncDir(invoke) { base -> SyncData in
      SyncData(data: try self.readSyncData(base, args.path).base64EncodedString())
    }
  }

  @objc public func syncWrite(_ invoke: Invoke) {
    let args: SyncWriteArgs
    do { args = try invoke.parseArgs(SyncWriteArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    withSyncDir(invoke) { base -> [String: String] in
      try self.writeSyncData(base, args.path, Data(args.text.utf8))
      return [:]
    }
  }

  @objc public func syncWriteBytes(_ invoke: Invoke) {
    let args: SyncWriteBytesArgs
    do { args = try invoke.parseArgs(SyncWriteBytesArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    withSyncDir(invoke) { base -> [String: String] in
      guard let data = Data(base64Encoded: args.data) else { throw syncError("Not base64: \(args.path)") }
      try self.writeSyncData(base, args.path, data)
      return [:]
    }
  }

  /// The names of a device's cover thumbnails; none if it has no covers folder.
  @objc public func syncListCovers(_ invoke: Invoke) {
    let args: SyncDeviceArgs
    do { args = try invoke.parseArgs(SyncDeviceArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    withSyncDir(invoke) { base -> CoverNames in
      guard isPlainName(args.device) else { throw syncError("Not a device: \(args.device)") }
      let device = base.appendingPathComponent(args.device, isDirectory: true)
      try self.refuseLink(device)
      let dir = device.appendingPathComponent(coversDir, isDirectory: true)
      try self.refuseLink(dir)
      let urls = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
      let names = urls.map(\.lastPathComponent)
        .filter { (try? syncParts("\(args.device)/\(coversDir)/\($0)")) != nil }
      return CoverNames(names: names.sorted())
    }
  }

  /// Removes a device's whole folder in `.yuga-sync`; one already gone is fine.
  @objc public func syncRemoveDevice(_ invoke: Invoke) {
    let args: SyncDeviceArgs
    do { args = try invoke.parseArgs(SyncDeviceArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    withSyncDir(invoke) { base -> [String: String] in
      guard isPlainName(args.device) else { throw syncError("Not a device: \(args.device)") }
      let dir = base.appendingPathComponent(args.device, isDirectory: true)
      try self.refuseLink(dir)
      guard FileManager.default.fileExists(atPath: dir.path) else { return [:] }
      try self.coordinated(writing: dir, options: .forDeleting) { at in
        do {
          try FileManager.default.removeItem(at: at)
        } catch CocoaError.fileNoSuchFile {}
      }
      return [:]
    }
  }

  /// Removes a sync file; one already gone is fine.
  @objc public func syncRemove(_ invoke: Invoke) {
    let args: SyncPathArgs
    do { args = try invoke.parseArgs(SyncPathArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    withSyncDir(invoke) { base -> [String: String] in
      let file = try self.syncFile(base, args.path)
      guard FileManager.default.fileExists(atPath: file.path) else { return [:] }
      try self.coordinated(writing: file, options: .forDeleting) { at in
        do {
          try FileManager.default.removeItem(at: at)
        } catch CocoaError.fileNoSuchFile {}
      }
      return [:]
    }
  }

  /// Deletes a book from the folder for good (a removed book the user asked
  /// to delete): only an EPUB file the scan could list, inside the folder,
  /// never a symlink, a folder or a sync file. A file already gone counts as deleted.
  @objc public func deleteBook(_ invoke: Invoke) {
    let args: ReadArgs
    do { args = try invoke.parseArgs(ReadArgs.self) } catch { return invoke.reject(error.localizedDescription) }
    readQueue.async {
      do {
        try self.withRoot { root in try self.deleteBook(root: root, ref: args.ref) }
        invoke.resolve()
      } catch {
        invoke.reject(error.localizedDescription)
      }
    }
  }

  private func deleteBook(root: URL, ref: String) throws {
    let outside = NSError(
      domain: "LibraryFolder", code: 2,
      userInfo: [NSLocalizedDescriptionKey: "Not a book in the library folder: `\(ref)`"])
    let parts = ref.split(separator: "/", omittingEmptySubsequences: false)
    if ref.isEmpty || !isBookName(String(ref.split(separator: "/").last ?? ""))
      || parts.contains(where: { $0.isEmpty || $0.hasPrefix(".") })
    {
      throw outside
    }
    let file = parts.reduce(root) { $0.appendingPathComponent(String($1)) }
    // The folders on the way resolved: one that is a symlink out of the folder is refused.
    let rootPath = root.resolvingSymlinksInPath().path + "/"
    let parent = file.deletingLastPathComponent().resolvingSymlinksInPath().path + "/"
    guard parent.hasPrefix(rootPath) else { throw outside }
    guard (try? file.checkResourceIsReachable()) == true else { return }
    let values = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
    guard values.isRegularFile == true, values.isSymbolicLink != true else { throw outside }
    try coordinated(writing: file, options: .forDeleting) { at in
      do {
        try FileManager.default.removeItem(at: at)
      } catch CocoaError.fileNoSuchFile {}
    }
  }
}

@_cdecl("init_plugin_library_folder")
func initPlugin() -> Plugin {
  return LibraryFolderPlugin()
}
