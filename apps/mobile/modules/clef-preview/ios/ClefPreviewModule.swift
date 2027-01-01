import ExpoModulesCore
import UserNotifications
import LocalAuthentication
import Network
import React
import UIKit.UIGestureRecognizerSubclass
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

private final class SpeechQueue: NSObject, AVSpeechSynthesizerDelegate {
  private let voice = AVSpeechSynthesizer()
  private var pending: [Promise] = []
  var speaking: Bool { !pending.isEmpty }

  override init() {
    super.init()
    voice.usesApplicationAudioSession = false
    voice.delegate = self
  }

  func speak(_ text: String, language: String?, promise: Promise) {
    let utterance = AVSpeechUtterance(string: text)
    let chinese = text.range(of: "[\\p{Han}]", options: .regularExpression) != nil
    utterance.voice = AVSpeechSynthesisVoice(language: language ?? (chinese ? "zh-CN" : "en-US"))
    pending.append(promise)
    voice.speak(utterance)
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    DispatchQueue.main.async {
      if !self.pending.isEmpty { self.pending.removeFirst().resolve(nil) }
    }
  }

  func stop() {
    voice.delegate = nil
    voice.stopSpeaking(at: .immediate)
    pending.forEach { $0.resolve(nil) }
    pending.removeAll()
  }
}

private func shareImage(_ title: String, _ subtitle: String, _ items: [[String:String]], _ dark: Bool) throws -> String {
  let ink = UIColor(white: dark ? 0.94 : 0.08, alpha: 1)
  let muted = UIColor(white: dark ? 0.72 : 0.43, alpha: 1)
  func label(_ text: String, _ size: CGFloat, _ color: UIColor, _ weight: UIFont.Weight = .regular) -> NSAttributedString {
    NSAttributedString(string: text, attributes: [.font: UIFont.systemFont(ofSize:size, weight:weight), .foregroundColor:color])
  }
  let rows = items.map { item -> (user:Bool, author:NSAttributedString, time:NSAttributedString, text:NSAttributedString, height:CGFloat) in
    let text = label(item["text"] ?? "", 17, ink)
    let height = text.boundingRect(with: CGSize(width:354, height:CGFloat.greatestFiniteMagnitude),
      options:[.usesLineFragmentOrigin,.usesFontLeading], context:nil).height
    return (item["role"] == "user", label(item["author"] ?? "", 13, muted, .medium),
            label(item["time"] ?? "", 12, muted), text, ceil(height)+60)
  }
  let height = rows.reduce(CGFloat(104)) { $0+$1.height+14 }
  let format = UIGraphicsImageRendererFormat()
  format.opaque = true
  format.scale = min(3, 32000/height)
  let png = UIGraphicsImageRenderer(size:CGSize(width:420,height:height),format:format).pngData { context in
    UIColor(white:dark ? 0.07 : 0.93,alpha:1).setFill()
    context.fill(CGRect(x:0,y:0,width:420,height:height))
    label(title,22,ink,.semibold).draw(in:CGRect(x:18,y:20,width:384,height:28))
    label(subtitle,13,muted).draw(in:CGRect(x:18,y:54,width:384,height:20))
    var y:CGFloat = 86
    for row in rows {
      let green = dark ? UIColor(red:0.12,green:0.44,blue:0.25,alpha:1) : UIColor(red:0.64,green:0.94,blue:0.48,alpha:1)
      (row.user ? green : UIColor(white: dark ? 0.17 : 1,alpha:1)).setFill()
      UIBezierPath(roundedRect:CGRect(x:18,y:y,width:384,height:row.height),cornerRadius:13).fill()
      row.author.draw(in:CGRect(x:33,y:y+12,width:344-row.time.size().width,height:18))
      row.time.draw(at:CGPoint(x:387-row.time.size().width,y:y+12))
      row.text.draw(with:CGRect(x:33,y:y+38,width:354,height:row.height-45),
        options:[.usesLineFragmentOrigin,.usesFontLeading], context:nil)
      y += row.height+14
    }
  }
  let file = FileManager.default.temporaryDirectory.appendingPathComponent("clef-share-" + UUID().uuidString + ".png")
  try png.write(to:file)
  return file.absoluteString
}

// Track displacement in the window so translating the page does not move the touch origin.
private final class SlideGesture: UIGestureRecognizer {
  var mode = ""
  private var origin = CGPoint.zero
  private var last = CGPoint.zero
  private var time: TimeInterval = 0
  private(set) var dx: CGFloat = 0
  private(set) var vx: CGFloat = 0

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let touch = touches.first, let surface = view as? SlideView else { return }
    mode = surface.mode
    if mode == "none" || (mode == "edge" && touch.location(in: surface).x >= 32) {
      state = .failed
      return
    }
    var child = touch.view
    while let current = child, current !== surface {
      if let inner = current as? SlideView, inner.mode == "edge" || inner.mode == "hide" {
        state = .failed
        return
      }
      child = current.superview
    }
    origin = touch.location(in: nil)
    last = origin
    time = touch.timestamp
    vx = 0
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let touch = touches.first else { return }
    let point = touch.location(in: nil)
    dx = point.x - origin.x
    let dt = touch.timestamp - time
    if dt > 0 { vx = (point.x - last.x) / (dt * 1000) }
    last = point
    time = touch.timestamp
    if state == .possible {
      let dy = abs(point.y - origin.y)
      if max(abs(dx), dy) <= 12 { return }
      let left = mode == "dismiss" || mode == "reveal"
      guard (left ? -dx : dx) > max(12, dy * 1.4) else { state = .failed; return }
      state = .began
    } else {
      state = .changed
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    if event.timestamp - time > 0.08 { vx = 0 }
    state = state == .possible ? .failed : .ended
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    state = state == .possible ? .failed : .cancelled
  }
}

private final class SlideView: ExpoView, UIGestureRecognizerDelegate {
  var mode = "none"
  var travel: CGFloat = 0
  let onSlide = EventDispatcher()
  let onSlideBegin = EventDispatcher()
  let onSlideEnd = EventDispatcher()
  required init(appContext: AppContext?) {
    super.init(appContext: appContext)
    let slide = SlideGesture(target: self, action: #selector(track))
    slide.delegate = self
    addGestureRecognizer(slide)
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
    (other.view as? UIScrollView)?.panGestureRecognizer === other
  }

  @objc private func track(_ gesture: SlideGesture) {
    if gesture.state == .began {
      var ancestor: UIView? = self
      while let view = ancestor {
        for handler in view.gestureRecognizers ?? [] where handler is RCTSurfaceTouchHandler {
          handler.isEnabled = false
          handler.isEnabled = true
        }
        ancestor = view.superview
      }
      onSlideBegin(["mode": gesture.mode])
    }
    let left = gesture.mode == "dismiss" || gesture.mode == "reveal"
    let opening = gesture.mode == "pull" || gesture.mode == "reveal"
    let distance = travel > 0 ? travel : bounds.width
    let dx = left ? -gesture.dx : gesture.dx
    let progress = min(1, max(0, opening ? dx / distance : 1 - dx / distance))
    if gesture.state == .ended || gesture.state == .cancelled {
      onSlideEnd(["mode": gesture.mode, "dx": dx, "vx": left ? -gesture.vx : gesture.vx,
                  "distance": distance, "cancelled": gesture.state == .cancelled])
      return
    }
    // RN 0.88 Fabric's native Animated.event uses the same dispatcher as RCTScrollView.
    let event = RCTScrollEvent(eventName: "onSlide", reactTag: NSNumber(value: tag),
      scrollViewContentOffset: CGPoint(x: progress, y: 0), scrollViewContentInset: .zero,
      scrollViewContentSize: bounds.size, scrollViewFrame: frame, scrollViewZoomScale: 1,
      userData: [:], coalescingKey: 0)!
    NotificationCenter.default.post(name: Notification.Name(RCTNotifyEventDispatcherObserversOfEvent_DEPRECATED),
                                    object: nil, userInfo: ["event": event])
  }
}

private func proxyConfiguration(_ proxy: [String: Any]) throws -> URLSessionConfiguration {
  guard let host = proxy["host"] as? String, let number = proxy["port"] as? NSNumber,
        let port = NWEndpoint.Port(rawValue: number.uint16Value) else { throw URLError(.badURL) }
  let socks = proxy["protocol"] as? String == "socks5"
  let user = proxy["username"] as? String ?? ""
  let password = proxy["password"] as? String ?? ""
  let config = URLSessionConfiguration.ephemeral
  if #available(iOS 17, *) {
    let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: port)
    var route = socks ? ProxyConfiguration(socksv5Proxy: endpoint) : ProxyConfiguration(httpCONNECTProxy: endpoint)
    route.allowFailover = false
    if !user.isEmpty { route.applyCredential(username: user, password: password) }
    config.proxyConfigurations = [route]
  } else if socks {
    var dictionary: [String: Any] = ["SOCKSEnable": 1, "SOCKSProxy": host, "SOCKSPort": number]
    if !user.isEmpty {
      dictionary[kCFStreamPropertySOCKSUser as String] = user
      dictionary[kCFStreamPropertySOCKSPassword as String] = password
    }
    config.connectionProxyDictionary = dictionary
  } else {
    config.connectionProxyDictionary = ["HTTPEnable": 1, "HTTPProxy": host, "HTTPPort": number,
                                         "HTTPSEnable": 1, "HTTPSProxy": host, "HTTPSPort": number]
  }
  return config
}

// The module's serial queue also runs all URLSession delegate callbacks.
private final class ProxyTransfer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  var chunk: ((Data) -> Void)?
  var complete: (([String: Any], Error?) -> Void)?
  var credential: URLCredential?
  private var body = Data()

  func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                  completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    if challenge.protectionSpace.isProxy(), challenge.previousFailureCount == 0, let credential {
      completionHandler(.useCredential, credential)
    } else {
      completionHandler(.performDefaultHandling, nil)
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    if let chunk, let response = dataTask.response as? HTTPURLResponse, (200..<300).contains(response.statusCode) {
      chunk(data)
    } else {
      body.append(data)
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let response = task.response as? HTTPURLResponse
    complete?(["status": response?.statusCode ?? 0, "headers": response?.allHeaderFields ?? [:],
               "body": String(decoding: body, as: UTF8.self)], error)
  }
}

public class ClefPreviewModule: Module {
  private let network = DispatchQueue(label: "com.clef.app.proxy")
  private lazy var callbacks: OperationQueue = {
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    queue.underlyingQueue = network
    return queue
  }()
  private var requests: [String: URLSessionDataTask] = [:]

  private func startRequest(_ id: String, _ options: [String: Any], stream: Bool = false,
                            complete: @escaping ([String: Any], Error?) -> Void) throws {
    guard let proxy = options["proxy"] as? [String: Any],
          let url = URL(string: options["url"] as? String ?? "") else { throw URLError(.badURL) }
    var request = URLRequest(url: url)
    request.httpMethod = options["method"] as? String
    request.allHTTPHeaderFields = options["headers"] as? [String: String]
    request.httpBody = (options["body"] as? String)?.data(using: .utf8)
    let config = try proxyConfiguration(proxy)
    if request.httpMethod == "HEAD" { request.timeoutInterval = 6 }
    let transfer = ProxyTransfer()
    if let user = proxy["username"] as? String, !user.isEmpty {
      transfer.credential = URLCredential(user: user, password: proxy["password"] as? String ?? "", persistence: .none)
    }
    if stream {
      transfer.chunk = { [weak self] data in
        self?.sendEvent("proxyStreamChunk", ["requestId": id, "data": data.base64EncodedString()])
      }
    }
    transfer.complete = { [weak self] result, error in
      self?.requests[id] = nil
      complete(result, error)
    }
    let session = URLSession(configuration: config, delegate: transfer, delegateQueue: callbacks)
    let task = session.dataTask(with: request)
    requests[id] = task
    task.resume()
    session.finishTasksAndInvalidate()
  }

  private var speech: SpeechQueue?
  private func stopSpeech() {
    speech?.stop()
    speech = nil
  }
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
    View(SlideView.self) {
      Events("onSlide", "onSlideBegin", "onSlideEnd")
      Prop("mode") { (view: SlideView, mode: String) in view.mode = mode }
      Prop("travel") { (view: SlideView, travel: Double) in view.travel = travel }
    }
    Events("proxyStreamChunk", "proxyStreamEnd", "proxyStreamError")
    AsyncFunction("proxyRequest") { (id: String, options: [String: Any], promise: Promise) throws in
      try self.startRequest(id, options) { result, error in
        if let error { promise.reject(error) } else { promise.resolve(result) }
      }
    }.runOnQueue(network)
    AsyncFunction("proxyStreamStart") { (id: String, options: [String: Any]) throws in
      try self.startRequest(id, options, stream: true) { [weak self] result, error in
        if let error {
          self?.sendEvent("proxyStreamError", ["requestId": id, "error": error.localizedDescription])
        } else {
          self?.sendEvent("proxyStreamEnd", result.merging(["requestId": id]) { _, value in value })
        }
      }
    }.runOnQueue(network)
    AsyncFunction("proxyCancel") { (id: String) in self.requests[id]?.cancel() }.runOnQueue(network)
    AsyncFunction("testProxy") { (proxy: [String: Any], promise: Promise) in
      let start = ProcessInfo.processInfo.systemUptime
      let options: [String: Any] = ["proxy": proxy, "url": "https://www.apple.com/library/test/success.html", "method": "HEAD"]
      do {
        try self.startRequest(UUID().uuidString, options) { response, error in
          let ms = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
          if let error {
            promise.resolve(["ok": false, "latencyMs": ms, "error": error.localizedDescription] as [String: Any])
          } else {
            promise.resolve(["ok": true, "latencyMs": ms, "status": response["status"]!] as [String: Any])
          }
        }
      } catch {
        promise.resolve(["ok": false, "latencyMs": 0, "error": error.localizedDescription] as [String: Any])
      }
    }.runOnQueue(network)
    OnDestroy {
      self.network.async { self.requests.values.forEach { $0.cancel() } }
    }
    AsyncFunction("requestNotificationPermission") { () async -> Bool in
      (try? await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound])) ?? false
    }
    AsyncFunction("scheduleNotification") { (id:String,title:String,body:String,url:String?) async throws in
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      content.sound = .default
      if let url { content.userInfo = ["url":url] }
      try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier:id,content:content,trigger:nil))
    }
    Function("biometricAvailable") { () -> String in
      let context = LAContext()
      guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,error:nil) else { return "none" }
      switch context.biometryType {
      case .faceID: return "faceid"
      case .touchID: return "touchid"
      default: return "none"
      }
    }
    AsyncFunction("authenticate") { (reason:String) async -> Bool in
      (try? await LAContext().evaluatePolicy(.deviceOwnerAuthentication,localizedReason:reason)) ?? false
    }
    AsyncFunction("renderShareImage") { (title:String,subtitle:String,items:[[String:String]],dark:Bool) throws -> String in
      try shareImage(title,subtitle,items,dark)
    }
    AsyncFunction("speak") { (text:String,language:String?,promise:Promise) in
      if self.speech == nil { self.speech = SpeechQueue() }
      self.speech?.speak(text,language:language,promise:promise)
    }.runOnQueue(.main)
    AsyncFunction("stopSpeaking") { self.stopSpeech() }.runOnQueue(.main)
    AsyncFunction("isSpeaking") { self.speech?.speaking ?? false }.runOnQueue(.main)
    OnAppEntersBackground {
      DispatchQueue.main.async { [weak self] in self?.stopSpeech() }
    }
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
              (share && url.resolvingSymlinksInPath().deletingLastPathComponent().path == FileManager.default.temporaryDirectory.resolvingSymlinksInPath().path &&
                url.lastPathComponent.hasPrefix("clef-share-") && url.pathExtension == "png") ||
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
        if url.lastPathComponent.hasPrefix("clef-share-") {
          controller.completionWithItemsHandler = { _,_,_,_ in try? FileManager.default.removeItem(at:url) }
        }
        controller.popoverPresentationController?.sourceView = presenter.view
        controller.popoverPresentationController?.sourceRect = presenter.view.bounds
        presenter.present(controller, animated: true)
      }
      return true
    }.runOnQueue(.main)
  }
}
