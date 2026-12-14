import AppKit
import ClefRemoteKit
import Darwin

final class HostFiles {
  private let files = RemoteTransfers(
    folder: FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Clef", isDirectory: true), phone: false)
  private var revision = 0
  var send: ((ToPhone) -> Void)?
  var binary: ((Data) -> Void)?
  private func audit(_ action: String) { emit("audit", ["action": action]) }
  init() {
    files.quarantine = { url in
      let tag =
        "0083;" + String(Int(Date().timeIntervalSince1970), radix: 16) + ";Clef;"
        + UUID().uuidString
      let rc = tag.withCString {
        setxattr(url.path, "com.apple.quarantine", $0, tag.utf8.count, 0, XATTR_NOFOLLOW)
      }
      guard rc == 0 else { throw RemoteError.invalid }
    }
    files.send = { [weak self] in self?.send?(.transfer(message: $0)) }
    files.binary = { [weak self] in self?.binary?($0) }
    files.progress = { [weak self] meta, offset, state, outgoing, url in
      guard let self else { return }
      if state == "queued" { self.audit("fileSend") }
      if state == "done", let url, !outgoing {
        self.audit("fileReceive")
        guard !RemotePrivacy.sensitive else { return }
        if meta.kind == .clipboardImage, let image = NSImage(contentsOf: url) {
          let pb = NSPasteboard.general
          pb.clearContents()
          pb.writeObjects([image])
          self.audit("clipboardWrite")
        } else if meta.kind == .clipboardFile {
          let pb = NSPasteboard.general
          pb.clearContents()
          pb.writeObjects([url as NSURL])
          self.audit("clipboardWrite")
        }
      }
      if state == "cancelled" { self.audit("fileFailed") }
      if state == "done" || offset % (1024 * 1024) == 0 {
        emit("telemetry", ["transferBytes": offset, "transferSize": meta.size])
      }
    }
  }
  func attach(_ id: String, relay: Bool) {
    revision += 1
    files.attach(peer: id, relay: relay)
  }
  func reset() {
    revision += 1
    files.reset()
  }
  func detach() {
    revision += 1
    files.detach()
    send = nil
    binary = nil
  }
  func receive(_ data: Data) { files.receive(data) }
  func accept(_ message: FileControl) { files.accept(message) }
  func put(_ value: RemoteClipboard) {
    guard !RemotePrivacy.sensitive, let text = value.textValue else {
      send?(.clipboardNone)
      return
    }
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(text, forType: .string)
    audit("clipboardWrite")
  }
  func read() {
    guard !RemotePrivacy.sensitive else {
      send?(.clipboardNone)
      return
    }
    let board = NSPasteboard.general
    audit("clipboardRead")
    if let urls = board.readObjects(
      forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty
    {
      return enqueue(urls, clipboard: true)
    }
    if let image = NSImage(pasteboard: board), let tiff = image.tiffRepresentation,
      let data = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]),
      data.count <= RemoteClipboard.maxImage
    {
      let url = FileManager.default.temporaryDirectory.appendingPathComponent(
        UUID().uuidString + ".png")
      do {
        try data.write(to: url, options: .atomic)
        let m = try files.enqueue(
          url, kind: .clipboardImage, temporary: true, name: "Clipboard.png")
        send?(.clipboard(value: .image(m.id)))
        return
      } catch { try? FileManager.default.removeItem(at: url) }
    }
    if let text = board.string(forType: .string), text.utf8.count <= RemoteClipboard.maxText {
      send?(.clipboard(value: .text(text)))
    } else {
      send?(.clipboardNone)
    }
  }
  private let zip = DispatchQueue(label: "clef.archive", qos: .utility)
  func enqueue(_ urls: [URL], clipboard: Bool = false) {
    guard urls.count <= 1000 else {
      send?(.clipboardNone)
      audit("fileFailed")
      return
    }
    let generation = revision
    for url in urls where url.isFileURL {
      let directory = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
      if !directory {
        start(url, clipboard: clipboard)
        continue
      }
      zip.async { [weak self] in
        let destination = FileManager.default.temporaryDirectory.appendingPathComponent(
          UUID().uuidString + ".zip")
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        process.arguments = ["-c", "-k", "--keepParent", url.path, destination.path]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let success: Bool
        do {
          try process.run()
          process.waitUntilExit()
          success = process.terminationStatus == 0
        } catch { success = false }
        DispatchQueue.main.async { [weak self] in
          guard let self, generation == self.revision, success else {
            try? FileManager.default.removeItem(at: destination)
            if generation == self?.revision { self?.audit("fileFailed") }
            return
          }
          self.start(destination, clipboard: clipboard, name: url.lastPathComponent + ".zip")
        }
      }
    }
  }
  private func start(_ url: URL, clipboard: Bool, name: String? = nil) {
    do {
      let m = try files.enqueue(
        url, kind: clipboard ? .clipboardFile : .file, temporary: name != nil, name: name)
      if clipboard { send?(.clipboard(value: .file(m.id))) }
    } catch {
      if name != nil { try? FileManager.default.removeItem(at: url) }
      audit("fileFailed")
      if clipboard { send?(.clipboardNone) }
    }
  }
}
