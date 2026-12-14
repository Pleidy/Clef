import ExpoModulesCore
import QuickLook
import UIKit
import UniformTypeIdentifiers

// Keep cache keys out of the Quick Look title without moving or renaming
// the cached original. This also covers legacy .doc and .xls documents.
private final class PreviewItem: NSObject, QLPreviewItem {
  let previewItemURL: URL?
  let previewItemTitle: String?

  init(_ url: URL) {
    previewItemURL = url
    previewItemTitle = url.lastPathComponent.replacingOccurrences(
      of: "^[a-f0-9]{64}-", with: "", options: .regularExpression)
    super.init()
  }
}

private final class DocumentPreview: QLPreviewController, QLPreviewControllerDataSource {
  var document: PreviewItem!
  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { document }
}

private final class ImportFiles: NSObject, UIDocumentPickerDelegate {
  let response: Promise
  init(_ response: Promise) { self.response = response; super.init() }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { response.resolve([] as [[String:String]]) }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    let fm = FileManager.default
    var copies = [URL]()
    var items = [[String:Any]]()
    do {
      let destination = try fm.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      for url in urls {
        let attrs = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey])
        guard attrs.isRegularFile == true, attrs.isSymbolicLink != true, let size = attrs.fileSize, size > 0 else { throw CocoaError(.fileReadUnsupportedScheme) }
        var ext = url.pathExtension.lowercased()
        if ext.range(of: "^[a-z0-9]{1,12}$", options:.regularExpression) == nil { ext = "bin" }
        let copy = destination.appendingPathComponent(UUID().uuidString + "." + ext)
        try fm.copyItem(at: url, to: copy)
        copies.append(copy)
        items.append(["file":copy.lastPathComponent, "size":size, "extension":ext, "name":url.lastPathComponent])
      }
      response.resolve(items)
    } catch {
      for copy in copies { try? fm.removeItem(at:copy) }
      response.reject("IMPORT_FAILED", "无法读取所选文件")
    }
  }
}

public class ClefPreviewModule: Module {
  private var importer: ImportFiles?
  public func definition() -> ModuleDefinition {
    Name("ClefPreview")
    AsyncFunction("pickFiles") { (promise: Promise) in
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        promise.reject("IMPORT_FAILED", "无法打开文件选择器")
        return
      }
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: true)
      let handler = ImportFiles(promise)
      self.importer = handler
      picker.delegate = handler
      picker.allowsMultipleSelection = true
      presenter.present(picker, animated: true)
    }.runOnQueue(.main)
    AsyncFunction("copyText") { (text: String) in
      UIPasteboard.general.string = text
    }.runOnQueue(.main)
    AsyncFunction("open") { (uri: String, share: Bool) -> Bool in
      guard let url = URL(string: uri), url.isFileURL,
            let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
            url.resolvingSymlinksInPath().path.hasPrefix(cache.resolvingSymlinksInPath().path + "/clef-"),
            FileManager.default.fileExists(atPath: url.path),
            let presenter = self.appContext?.utilities?.currentViewController() else { return false }
      if !share && QLPreviewController.canPreview(url as NSURL) {
        let preview = DocumentPreview()
        preview.document = PreviewItem(url)
        preview.dataSource = preview
        presenter.present(preview, animated: true)
      } else {
        let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        controller.popoverPresentationController?.sourceView = presenter.view
        controller.popoverPresentationController?.sourceRect = presenter.view.bounds
        presenter.present(controller, animated: true)
      }
      return true
    }.runOnQueue(.main)
  }
}
