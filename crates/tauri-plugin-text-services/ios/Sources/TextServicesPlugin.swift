import SwiftRs
import SwiftUI
import Tauri
import UIKit

#if canImport(Translation)
  import Translation
#endif

struct TextArgs: Decodable {
  let text: String
}

struct Handled: Encodable {
  let handled: Bool
}

/// The system's definition sheet for Look up, and its Translate sheet (iOS
/// 17.4+) for Translate. `handled: false` when there is none, and the app
/// falls back to an online one.
class TextServicesPlugin: Plugin {
  @objc public func lookUp(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(TextArgs.self)
    DispatchQueue.main.async {
      guard let presenter = self.presenter() else {
        return invoke.resolve(Handled(handled: false))
      }
      let sheet = UIReferenceLibraryViewController(term: args.text)
      sheet.modalPresentationStyle = .formSheet
      presenter.present(sheet, animated: true)
      invoke.resolve(Handled(handled: true))
    }
  }

  @objc public func translate(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(TextArgs.self)
    DispatchQueue.main.async {
      #if canImport(Translation)
        if #available(iOS 17.4, *), let presenter = self.presenter() {
          // The sheet is SwiftUI only: present it from a clear, full-screen
          // host, which goes when the sheet does.
          let host = UIHostingController<TranslationHost?>(rootView: nil)
          host.rootView = TranslationHost(text: args.text) { [weak host] in
            host?.dismiss(animated: false)
          }
          host.modalPresentationStyle = .overFullScreen
          host.view.backgroundColor = .clear
          presenter.present(host, animated: false)
          return invoke.resolve(Handled(handled: true))
        }
      #endif
      invoke.resolve(Handled(handled: false))
    }
  }

  /// The top view controller, which can present: the webview's, or whatever it shows.
  private func presenter() -> UIViewController? {
    var top = manager.viewController
    while let shown = top?.presentedViewController, !shown.isBeingDismissed {
      top = shown
    }
    return top
  }
}

#if canImport(Translation)
  @available(iOS 17.4, *)
  struct TranslationHost: View {
    let text: String
    let onDone: () -> Void
    @State private var shown = false

    var body: some View {
      Color.clear
        .ignoresSafeArea()
        .translationPresentation(isPresented: $shown, text: text)
        .onAppear { shown = true }
        .onChange(of: shown) { _, now in
          if !now { onDone() }
        }
    }
  }
#endif

@_cdecl("init_plugin_text_services")
func initPlugin() -> Plugin {
  return TextServicesPlugin()
}
