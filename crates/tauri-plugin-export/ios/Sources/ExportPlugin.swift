import SwiftRs
import Tauri
import UIKit

struct ShareArgs: Decodable {
  let path: String
  let mime: String
}

struct Shared: Encodable {
  let shared: Bool
}

/// The share sheet for a file the app wrote to its cache's `exports/`:
/// Save to Files, send it, or open it in another app.
class ExportPlugin: Plugin {
  @objc public func share(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ShareArgs.self)
    let file = URL(fileURLWithPath: args.path).standardizedFileURL
    guard file.deletingLastPathComponent().lastPathComponent == "exports",
      FileManager.default.fileExists(atPath: file.path)
    else {
      return invoke.reject("Not an export: \(args.path)")
    }
    DispatchQueue.main.async {
      guard let presenter = self.presenter() else {
        return invoke.reject("No window to show the share sheet in")
      }
      let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
      sheet.completionWithItemsHandler = { _, completed, _, _ in
        invoke.resolve(Shared(shared: completed))
      }
      // iPad: a popover, from the middle of the screen.
      if let popover = sheet.popoverPresentationController {
        popover.sourceView = presenter.view
        popover.sourceRect = CGRect(
          x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
        popover.permittedArrowDirections = []
      }
      presenter.present(sheet, animated: true)
    }
  }

  private func presenter() -> UIViewController? {
    var top = manager.viewController
    while let shown = top?.presentedViewController, !shown.isBeingDismissed {
      top = shown
    }
    return top
  }
}

@_cdecl("init_plugin_export")
func initPlugin() -> Plugin {
  return ExportPlugin()
}
