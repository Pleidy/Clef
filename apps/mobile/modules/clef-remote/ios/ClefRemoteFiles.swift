import ClefRemoteKit
import PhotosUI
import UIKit
import UniformTypeIdentifiers

final class ClefRemoteFiles: NSObject, UIDocumentPickerDelegate, PHPickerViewControllerDelegate {
  static var presenter: UIViewController? {
    var view = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first(
      where: { $0.activationState == .foregroundActive })?.keyWindow?.rootViewController
    while let shown = view?.presentedViewController { view = shown }
    return view
  }
  unowned let session: ClefRemoteSession
  let transfer = RemoteTransfers(
    folder: FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("ClefRemote", isDirectory: true), phone: true)
  private var epoch = 0
  private var received = [UInt32: URL]()
  private var previous = ""
  private var pickerEpoch = 0
  private var lastUpdate = [UInt32: Double]()
  init(_ session: ClefRemoteSession) {
    self.session = session
    super.init()
    transfer.send = { [weak self] in self?.session.send(.transfer(message: $0)) }
    transfer.binary = { [weak self] in self?.session.transmit($0) }
    transfer.confirm = { [weak self] in
      self?.session.cellular == true && $0.size > 100 * 1024 * 1024
    }
    transfer.confirmSend = transfer.confirm
    transfer.progress = { [weak self] meta, offset, state, outgoing, url in
      guard let self else { return }
      let now = ProcessInfo.processInfo.systemUptime
      if state == "progress" && now - (self.lastUpdate[meta.id] ?? 0) < 0.15 { return }
      self.lastUpdate[meta.id] = now
      if let url {
        self.received[meta.id] = url
        if meta.kind == .clipboardImage, let image = UIImage(contentsOfFile: url.path) {
          UIPasteboard.general.image = image
        }
        if meta.kind == .clipboardFile { UIPasteboard.general.url = url }
      }
      let image =
        UTType(filenameExtension: (meta.name as NSString).pathExtension)?.conforms(to: .image)
        == true
      self.session.event?([
        "item": [
          "id": meta.id, "name": meta.name, "size": meta.size, "offset": offset, "state": state,
          "outgoing": outgoing, "image": image,
        ] as [String: Any]
      ])
    }
  }
  func connect(_ peer: String) {
    if previous != peer {
      received.removeAll()
      previous = peer
    }
    transfer.attach(peer: peer, relay: session.relayed)
  }
  func disconnect() {
    epoch += 1
    transfer.detach()
  }
  private func note(_ message: String) { session.event?(["notice": message]) }
  func clipboard(_ content: RemoteClipboard) {
    if let text = content.textValue {
      UIPasteboard.general.string = text
      note("已复制到手机剪贴板")
    }
  }
  func perform(_ action: String, _ id: UInt32) {
    switch action {
    case "read": session.send(.clipboardGet)
    case "write":
      let board = UIPasteboard.general
      if let url = board.url, url.isFileURL {
        submit([url], .clipboardFile)
        return
      }
      if let image = board.image, let data = image.pngData(), data.count <= RemoteClipboard.maxImage
      {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(
          UUID().uuidString + ".png")
        do {
          try data.write(to: url)
          submit([url], .clipboardImage, temporary: true)
        } catch { note("无法发送图片") }
      } else if let text = board.string, text.utf8.count <= RemoteClipboard.maxText {
        session.send(.clipboard(value: .text(text)))
        note("已发送剪贴板文本")
      } else {
        note("没有可发送的内容，文本上限 64 KiB，图片上限 20 MiB。")
      }
    case "files":
      pickerEpoch = epoch
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: true)
      picker.allowsMultipleSelection = true
      picker.delegate = self
      Self.presenter?.present(picker, animated: true)
    case "photos":
      pickerEpoch = epoch
      var config = PHPickerConfiguration()
      config.filter = .images
      config.selectionLimit = 1000
      let picker = PHPickerViewController(configuration: config)
      picker.delegate = self
      Self.presenter?.present(picker, animated: true)
    case "pause": transfer.pause(id)
    case "resume": transfer.resume(id)
    case "cancel": transfer.cancel(id)
    case "share":
      guard let url = received[id], let view = Self.presenter else { return }
      let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = view.view
      sheet.popoverPresentationController?.sourceRect = CGRect(
        x: view.view.bounds.midX, y: view.view.bounds.midY, width: 1, height: 1)
      sheet.completionWithItemsHandler = { [weak self] _, done, _, error in
        DispatchQueue.main.async {
          if done { self?.note("已共享文件") } else if error != nil { self?.note("共享失败") }
        }
      }
      view.present(sheet, animated: true)
    case "save":
      guard let url = received[id] else { return }
      PHPhotoLibrary.requestAuthorization(for: .addOnly) { [weak self] state in
        guard state == .authorized || state == .limited else {
          DispatchQueue.main.async { self?.note("请允许添加照片") }
          return
        }
        PHPhotoLibrary.shared().performChanges({
          PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: url, options: nil)
        }) { done, _ in
          DispatchQueue.main.async { self?.note(done ? "已保存到相册" : "无法保存图片") }
        }
      }
    default: break
    }
  }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL])
  {
    guard pickerEpoch == epoch else { return }
    submit(urls, .file, temporary: true)
  }
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    let token = pickerEpoch
    guard token == epoch else { return }
    let group = DispatchGroup()
    let queue = DispatchQueue(label: "clef.photo.import")
    var urls = [URL]()
    for result in results.prefix(1000) {
      let provider = result.itemProvider
      guard
        let type = provider.registeredTypeIdentifiers.first(where: {
          UTType($0)?.conforms(to: .image) == true
        })
      else { continue }
      group.enter()
      provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
        defer { group.leave() }
        guard let url else { return }
        let dest = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
          .appendingPathExtension(url.pathExtension)
        do {
          try FileManager.default.copyItem(at: url, to: dest)
          queue.sync { urls.append(dest) }
        } catch {}
      }
    }
    group.notify(queue: .main) { [weak self] in
      guard let self, self.epoch == token else {
        for u in urls { try? FileManager.default.removeItem(at: u) }
        return
      }
      if urls.count != results.count { self.note("部分照片无法读取") }
      self.submit(urls, .photo, temporary: true)
    }
  }
  private func submit(_ urls: [URL], _ kind: RemoteFile.Kind, temporary: Bool = false) {
    guard !urls.isEmpty else { return }
    let token = epoch
    let clear = {
      if temporary { for url in urls { try? FileManager.default.removeItem(at: url) } }
    }
    guard urls.count <= 1000 else {
      clear()
      note("单批最多 1000 项")
      return
    }
    let size = urls.reduce(0) {
      $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
    }
    let needsConfirmation = session.cellular && size > 100 * 1024 * 1024
    let run = { [weak self] in
      guard let self, self.epoch == token else {
        clear()
        return
      }
      for url in urls {
        do {
          let meta = try self.transfer.enqueue(
            url, kind: kind, temporary: temporary, confirmed: needsConfirmation)
          if kind == .clipboardImage { self.session.send(.clipboard(value: .image(meta.id))) }
          if kind == .clipboardFile { self.session.send(.clipboard(value: .file(meta.id))) }
        } catch {
          if temporary { try? FileManager.default.removeItem(at: url) }
          self.note("无法发送文件，单文件上限 4 GiB。")
        }
      }
    }
    if needsConfirmation {
      let alert = UIAlertController(
        title: "使用蜂窝网络发送？", message: "文件共 \(size/1024/1024) MB，可能产生流量费用。", preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in clear() })
      alert.addAction(UIAlertAction(title: "继续", style: .default) { _ in run() })
      DispatchQueue.main.async { Self.presenter?.present(alert, animated: true) }
    } else {
      run()
    }
  }
}
