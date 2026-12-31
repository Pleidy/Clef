import ExpoModulesCore
import QuickLook
import Photos
import AVFoundation
import ImageIO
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

private func importFile(_ url: URL, name: String, photo: Bool) throws -> [String:Any] {
  let fm = FileManager.default
  let attrs = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey])
  guard attrs.isRegularFile == true, attrs.isSymbolicLink != true, let size = attrs.fileSize else {
    throw CocoaError(.fileReadUnsupportedScheme)
  }
  let destination = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
  var ext = url.pathExtension.lowercased()
  if ext.range(of: "^[a-z0-9]{1,12}$", options:.regularExpression) == nil { ext = "bin" }
  var filename = name
  var jpeg: Data?
  let heic = ["heic","heif"].contains(ext) || ["heic","heif"].contains((name as NSString).pathExtension.lowercased())
  if size > 0 && (photo || heic),
     let source = CGImageSourceCreateWithURL(url as CFURL, nil),
     let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString:Any] {
    let side = max(properties[kCGImagePropertyPixelWidth] as? Int ?? 0, properties[kCGImagePropertyPixelHeight] as? Int ?? 0)
    if CGImageSourceGetType(source) as String? == UTType.png.identifier {
      ext = "png"
    } else if heic || side > 2000 {
      let options: [CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
        kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:2000]
      guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
            let data = UIImage(cgImage:image).jpegData(compressionQuality:0.85) else { throw CocoaError(.fileReadCorruptFile) }
      jpeg = data
      ext = "jpg"
      filename = (name as NSString).deletingPathExtension + ".jpg"
    }
  }
  let file = destination.appendingPathComponent(UUID().uuidString + "." + ext)
  let length = jpeg?.count ?? size
  if length > 0 && length <= 32 * 1024 * 1024 {
    if let jpeg { try jpeg.write(to:file) } else { try fm.copyItem(at:url, to:file) }
  }
  return ["file":file.lastPathComponent, "size":length, "extension":ext, "name":filename]
}

private final class ImportFiles: NSObject, UIDocumentPickerDelegate {
  let response: Promise
  init(_ response: Promise) { self.response = response; super.init() }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { response.resolve([] as [[String:String]]) }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    DispatchQueue.global(qos:.userInitiated).async { [response] in
      let items: [[String:Any]] = urls.map { url in
        autoreleasepool {
          do { return try importFile(url, name:url.lastPathComponent, photo:false) }
          catch { return ["name":url.lastPathComponent, "error":"无法读取"] }
        }
      }
      response.resolve(items)
    }
  }
}

public class ClefPreviewModule: Module {
  private var task = UIBackgroundTaskIdentifier.invalid
  private var completion: Promise?
  private func finish() {
    if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid }
    completion?.resolve(nil)
    completion = nil
  }
  private var importer: ImportFiles?
  public func definition() -> ModuleDefinition {
    Name("ClefPreview")
    AsyncFunction("beginUpload") { (promise: Promise) in
      self.completion = promise
      self.task = UIApplication.shared.beginBackgroundTask { self.finish() }
      if self.task == .invalid { self.finish() }
    }.runOnQueue(.main)
    AsyncFunction("endUpload") { self.finish() }.runOnQueue(.main)
    Function("haptic") { (style: String) in
      DispatchQueue.main.async {
        switch style {
        case "selection": UISelectionFeedbackGenerator().selectionChanged()
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
        default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
      }
    }
    AsyncFunction("directPhoto") { (uri: String) throws -> String in
      let options: [CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
        kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:2000]
      guard let url = URL(string:uri), url.isFileURL,
            let source = CGImageSourceCreateWithURL(url as CFURL, nil),
            let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
            let jpeg = UIImage(cgImage:image).jpegData(compressionQuality:0.78) else {
        throw CocoaError(.fileReadCorruptFile)
      }
      let dir = FileManager.default.urls(for:.documentDirectory, in:.userDomainMask)[0]
        .appendingPathComponent("direct-media")
      let name = UUID().uuidString + ".jpg"
      try jpeg.write(to:dir.appendingPathComponent(name))
      return name
    }
    Function("hasImage") { UIPasteboard.general.hasImages }
    AsyncFunction("pasteImage") { (promise: Promise) in
      let board = UIPasteboard.general
      let raw = [UTType.heic, .heif, .jpeg, .png].lazy.compactMap {
        board.data(forPasteboardType:$0.identifier)
      }.first
      let image = raw == nil ? board.image : nil
      DispatchQueue.global(qos:.userInitiated).async {
        do {
          guard let data = raw ?? image?.jpegData(compressionQuality:0.85),
                let source = CGImageSourceCreateWithData(data as CFData, nil),
                let type = CGImageSourceGetType(source) as String?,
                let ext = UTType(type)?.preferredFilenameExtension else { throw CocoaError(.fileReadCorruptFile) }
          let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + ext)
          try data.write(to:url)
          defer { try? FileManager.default.removeItem(at:url) }
          promise.resolve(try importFile(url, name:"粘贴图片." + ext, photo:true))
        } catch { promise.reject("IMPORT_FAILED", "无法读取剪贴板图片") }
      }
    }.runOnQueue(.main)
    AsyncFunction("saveImage") { (uri:String, promise:Promise) in
      guard let url = URL(string:uri), url.isFileURL else { promise.resolve(false); return }
      PHPhotoLibrary.requestAuthorization(for:.addOnly) { status in
        guard status == .authorized || status == .limited else { promise.resolve(false); return }
        PHPhotoLibrary.shared().performChanges({
          PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL:url)
        }) { success, _ in promise.resolve(success) }
      }
    }
    AsyncFunction("importVideo") { (uri: String, name: String, compress: Bool) async throws -> [String:Any] in
      guard let url = URL(string:uri), url.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      let base = (name as NSString).deletingPathExtension
      if !compress {
        return try importFile(url, name:base + "." + url.pathExtension.lowercased(), photo:false)
      }
      let asset = AVURLAsset(url:url)
      // Short screen recordings benefit from a higher-resolution first pass.
      let duration = try await asset.load(.duration)
      var presets = [AVAssetExportPresetMediumQuality, AVAssetExportPresetLowQuality]
      if duration.seconds < 50 { presets.insert(AVAssetExportPreset1280x720, at:0) }
      for preset in presets {
        guard let exporter = AVAssetExportSession(asset:asset, presetName:preset),
              exporter.supportedFileTypes.contains(.mp4) else { continue }
        let output = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
        defer { try? FileManager.default.removeItem(at:output) }
        exporter.outputURL = output
        exporter.outputFileType = .mp4
        await exporter.export()
        guard exporter.status == .completed else { continue }
        let item = try importFile(output, name:base + ".mp4", photo:false)
        if (item["size"] as? Int ?? 0) <= 32 * 1024 * 1024 || preset == AVAssetExportPresetLowQuality { return item }
      }
      throw CocoaError(.fileReadCorruptFile)
    }
    AsyncFunction("importPhoto") { (uri: String, name: String) throws -> [String:Any] in
      guard let url = URL(string:uri), url.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      return try importFile(url, name:name, photo:true)
    }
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
            let documents = FileManager.default.urls(for:.documentDirectory, in:.userDomainMask).first,
            url.resolvingSymlinksInPath().path.hasPrefix(cache.resolvingSymlinksInPath().path + "/clef-") ||
              (url.resolvingSymlinksInPath().deletingLastPathComponent().path == documents.resolvingSymlinksInPath().path &&
                UUID(uuidString:url.deletingPathExtension().lastPathComponent) != nil),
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
