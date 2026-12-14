import Foundation

public struct RemoteFile: Codable, Equatable {
  public enum Kind: String, Codable { case file, photo, clipboardImage, clipboardFile }
  public let id: UInt32, name: String, size: UInt64, kind: Kind
  public init(id: UInt32, name: String, size: UInt64, kind: Kind = .file) throws {
    self.id = id
    self.name = name
    self.size = size
    self.kind = kind
    try validate()
  }
  public func validate() throws {
    guard id > 0, !name.isEmpty, !name.hasPrefix("."), name.utf8.count <= 240,
      name == name.trimmingCharacters(in: .whitespacesAndNewlines),
      name.rangeOfCharacter(
        from: CharacterSet(charactersIn: "/\\:").union(.controlCharacters).union(.illegalCharacters)
      ) == nil,
      size <= 4 * 1024 * 1024 * 1024, kind != .clipboardImage || size <= RemoteClipboard.maxImage
    else { throw RemoteError.invalid }
  }
}
public enum FileControl: Codable {
  case requestResume(UInt32)
  case offer(RemoteFile)
  case ack(UInt32, UInt64)
  case pause(UInt32)
  case resume(UInt32, UInt64)
  case cancel(UInt32)
  case complete(UInt32)
}
public struct FilePiece {
  public static let limit = 192 * 1024
  public let id: UInt32, offset: UInt64, bytes: Data
  public init(_ id: UInt32, _ offset: UInt64, _ bytes: Data) throws {
    guard !bytes.isEmpty, bytes.count <= Self.limit else { throw RemoteError.invalid }
    self.id = id
    self.offset = offset
    self.bytes = bytes
  }
  public var data: Data { Data([7]) + id.bytes + offset.bytes + bytes }
  public init(data: Data) throws {
    guard data.first == 7, data.count > 13, data.count <= 13 + Self.limit else {
      throw RemoteError.invalid
    }
    try self.init(data.number(1), data.number(5), Data(data.dropFirst(13)))
  }
}
public struct FileWindow {
  public var relay: Bool
  public init(relay: Bool) { self.relay = relay }
  public var limit: UInt64 { relay ? 512 * 1024 : 4 * 1024 * 1024 }
  public func next(sent: UInt64, ack: UInt64, size: UInt64) -> Int {
    guard sent >= ack, sent - ack < limit, sent < size else { return 0 }
    return Int(min(UInt64(FilePiece.limit), size - sent, limit - (sent - ack)))
  }
}
public final class FileSink {
  public let meta: RemoteFile, partial: URL
  public private(set) var offset: UInt64 = 0
  private let file: FileHandle
  private var finished = false
  public init(_ meta: RemoteFile, folder: URL) throws {
    try meta.validate()
    self.meta = meta
    let fm = FileManager.default
    try fm.createDirectory(at: folder, withIntermediateDirectories: true)
    let attrs = try fm.attributesOfItem(atPath: folder.path)
    guard attrs[.type] as? FileAttributeType == .typeDirectory,
      let free =
        (try fm.attributesOfFileSystem(forPath: folder.path)[.systemFreeSize] as? NSNumber)?
        .uint64Value,
      free >= meta.size + 256 * 1024 * 1024
    else { throw RemoteError.invalid }
    partial = folder.appendingPathComponent(".clef-" + UUID().uuidString + ".part")
    let fd = open(partial.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard fd >= 0 else { throw RemoteError.invalid }
    file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
  }
  public func write(_ piece: FilePiece) throws {
    guard !finished, piece.id == meta.id, piece.offset == offset,
      UInt64(piece.bytes.count) <= meta.size - offset
    else { throw RemoteError.invalid }
    try file.write(contentsOf: piece.bytes)
    offset += UInt64(piece.bytes.count)
  }
  public func finish(beforeMove: (URL) throws -> Void = { _ in }) throws -> URL {
    guard !finished, offset == meta.size else { throw RemoteError.invalid }
    try file.close()
    try beforeMove(partial)
    let folder = partial.deletingLastPathComponent()
    let ext = (meta.name as NSString).pathExtension
    let stem = (meta.name as NSString).deletingPathExtension
    for n in 0...10000 {
      let name = n == 0 ? meta.name : stem + " (\(n))" + (ext.isEmpty ? "" : "." + ext)
      let url = folder.appendingPathComponent(name)
      // Atomic no-replace publication, including when another process creates the same name.
      if link(partial.path, url.path) == 0 {
        try FileManager.default.removeItem(at: partial)
        finished = true
        return url
      }
      if errno != EEXIST { throw RemoteError.invalid }
    }
    throw RemoteError.invalid
  }
  public func cancel() {
    if !finished {
      try? file.close()
      try? FileManager.default.removeItem(at: partial)
      finished = true
    }
  }
  deinit { cancel() }
}

// One active sender in each direction bounds total in-flight bytes independently of batch size.
// Persist offsets across transport replacement only within the same authenticated peer.
public final class RemoteTransfers {
  public let folder: URL
  public var send: ((FileControl) -> Void)?, binary: ((Data) -> Void)?
  public var progress: ((RemoteFile, UInt64, String, Bool, URL?) -> Void)?
  public var confirm: ((RemoteFile) -> Bool)?
  public var confirmSend: ((RemoteFile) -> Bool)?
  private var approved = Set<UInt32>()
  public var quarantine: ((URL) throws -> Void)?
  private var window = FileWindow(relay: false)
  private var incoming = [UInt32: FileSink]()
  private var completed = [UInt32: RemoteFile]()
  private var paused = Set<UInt32>(), pendingConfirmation = Set<UInt32>()
  private var sending = [Source]()
  private var live = false, pumping = false, peer = ""
  private var expiry: DispatchWorkItem?
  private var cutoff = Double.infinity
  private let phone: Bool
  private final class Source {
    let meta: RemoteFile, url: URL, temporary: Bool
    let modified: Date?, inode: UInt64?
    var file: FileHandle?
    var sent: UInt64 = 0, ack: UInt64 = 0
    var accepted = false
    init(_ meta: RemoteFile, _ url: URL, _ temporary: Bool, _ attr: [FileAttributeKey: Any]) {
      modified = attr[.modificationDate] as? Date
      inode = (attr[.systemFileNumber] as? NSNumber)?.uint64Value
      self.meta = meta
      self.url = url
      self.temporary = temporary
    }
    func openForReading() throws -> FileHandle {
      let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
      guard attrs[.type] as? FileAttributeType == .typeRegular,
        (attrs[.systemFileNumber] as? NSNumber)?.uint64Value == inode,
        (attrs[.size] as? NSNumber)?.uint64Value == meta.size,
        attrs[.modificationDate] as? Date == modified
      else { throw RemoteError.invalid }
      let fd = open(url.path, O_RDONLY | O_NOFOLLOW)
      guard fd >= 0 else { throw RemoteError.invalid }
      return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }
    deinit {
      try? file?.close()
      if temporary { try? FileManager.default.removeItem(at: url) }
    }
  }
  public init(folder: URL, phone: Bool) {
    self.folder = folder
    self.phone = phone
  }
  public func attach(peer: String, relay: Bool, now: Double = ProcessInfo.processInfo.systemUptime)
  {
    if peer != self.peer || now >= cutoff { reset() }
    self.peer = peer
    expiry?.cancel()
    cutoff = .infinity
    live = true
    window.relay = relay
    offer()
  }
  public func detach(now: Double = ProcessInfo.processInfo.systemUptime) {
    guard live else { return }
    live = false
    cutoff = now + 3600
    for s in sending {
      s.accepted = false
      try? s.file?.close()
      s.file = nil
    }
    let task = DispatchWorkItem { [weak self] in self?.reset() }
    expiry = task
    DispatchQueue.main.asyncAfter(deadline: .now() + 3600, execute: task)
  }
  public func reset() {
    expiry?.cancel()
    live = false
    incoming.removeAll()
    completed.removeAll()
    sending = []
    paused = []
    pendingConfirmation = []
    approved = []
    peer = ""
  }
  private func offer() {
    guard live, let s = sending.first else { return }
    s.accepted = false
    if !approved.contains(s.meta.id), confirmSend?(s.meta) == true {
      pendingConfirmation.insert(s.meta.id)
      paused.insert(s.meta.id)
      update(s.meta.id, "confirm")
      return
    }
    send?(.offer(s.meta))
    if paused.contains(s.meta.id) { send?(.pause(s.meta.id)) }
  }
  @discardableResult public func enqueue(
    _ url: URL, kind: RemoteFile.Kind = .file, temporary: Bool = false, name: String? = nil,
    confirmed: Bool = false
  ) throws -> RemoteFile {
    guard live, sending.count < 1000 else { throw RemoteError.invalid }
    let attr = try FileManager.default.attributesOfItem(atPath: url.path)
    guard attr[.type] as? FileAttributeType == .typeRegular, let size = attr[.size] as? NSNumber
    else { throw RemoteError.invalid }
    let id = UInt32.random(in: 1...0x7fff_ffff) | (phone ? 0x8000_0000 : 0)
    guard !sending.contains(where: { $0.meta.id == id }) else { throw RemoteError.invalid }
    let meta = try RemoteFile(
      id: id, name: name ?? url.lastPathComponent, size: size.uint64Value, kind: kind)
    if confirmed { approved.insert(id) }
    sending.append(Source(meta, url, temporary, attr))
    progress?(meta, 0, "queued", true, nil)
    if sending.count == 1 { offer() }
    return meta
  }
  private func pump() {
    guard !pumping, live, let s = sending.first, s.accepted, !paused.contains(s.meta.id) else {
      return
    }
    let n = window.next(sent: s.sent, ack: s.ack, size: s.meta.size)
    guard n > 0 else { return }
    pumping = true
    DispatchQueue.main.async { [weak self, weak s] in
      guard let self else { return }
      self.pumping = false
      guard let s, self.live, self.sending.first === s, s.accepted, !self.paused.contains(s.meta.id)
      else { return self.pump() }
      do {
        let n = self.window.next(sent: s.sent, ack: s.ack, size: s.meta.size)
        guard n > 0 else { return }
        if s.file == nil { s.file = try s.openForReading() }
        try s.file?.seek(toOffset: s.sent)
        guard let bytes = try s.file?.read(upToCount: n), !bytes.isEmpty else {
          throw RemoteError.invalid
        }
        let piece = try FilePiece(s.meta.id, s.sent, bytes)
        s.sent += UInt64(bytes.count)
        self.binary?(piece.data)
        self.pump()
      } catch { self.cancel(s.meta.id) }
    }
  }
  private func update(_ id: UInt32, _ state: String) {
    if let sink = incoming[id] { progress?(sink.meta, sink.offset, state, false, nil) }
    if let source = sending.first(where: { $0.meta.id == id }) {
      progress?(source.meta, source.ack, state, true, nil)
    }
  }
  public func pause(_ id: UInt32) {
    paused.insert(id)
    send?(.pause(id))
    update(id, "paused")
  }
  public func resume(_ id: UInt32) {
    paused.remove(id)
    if pendingConfirmation.remove(id) != nil {
      approved.insert(id)
      if sending.first?.meta.id == id { return offer() }
    }
    if let sink = incoming[id] {
      send?(.resume(id, sink.offset))
    } else if let s = sending.first, s.meta.id == id {
      s.accepted = false
      send?(.requestResume(id))
    }
    update(id, "progress")
    pump()
  }
  public func cancel(_ id: UInt32) {
    send?(.cancel(id))
    remove(id)
  }
  private func remove(_ id: UInt32) {
    update(id, "cancelled")
    approved.remove(id)
    paused.remove(id)
    pendingConfirmation.remove(id)
    incoming.removeValue(forKey: id)?.cancel()
    let first = sending.first?.meta.id == id
    sending.removeAll { $0.meta.id == id }
    if first { offer() }
  }
  public func accept(_ m: FileControl) {
    guard live else { return }
    switch m {
    case .requestResume(let id):
      guard let sink = incoming[id], !pendingConfirmation.contains(id) else { return }
      paused.remove(id)
      update(id, "progress")
      send?(.resume(id, sink.offset))
    case .offer(let meta):
      do {
        try meta.validate()
        guard (meta.id >> 31 == 1) != phone else { throw RemoteError.invalid }
        if completed[meta.id] == meta { return send?(.complete(meta.id)) ?? () }
        let sink: FileSink
        if let old = incoming[meta.id] {
          guard old.meta == meta else { throw RemoteError.invalid }
          sink = old
        } else {
          guard incoming.count < 1000 else { throw RemoteError.invalid }
          sink = try FileSink(meta, folder: folder)
          incoming[meta.id] = sink
        }
        if !approved.contains(meta.id), confirm?(meta) == true {
          pendingConfirmation.insert(meta.id)
          paused.insert(meta.id)
          send?(.pause(meta.id))
          update(meta.id, "confirm")
          return
        }
        if paused.contains(meta.id) {
          send?(.pause(meta.id))
          update(meta.id, pendingConfirmation.contains(meta.id) ? "confirm" : "paused")
          return
        }
        if meta.size == 0 {
          try finish(sink)
          return
        }
        update(meta.id, "progress")
        send?(.resume(meta.id, sink.offset))
      } catch { cancel(meta.id) }
    case .resume(let id, let offset):
      guard let s = sending.first, s.meta.id == id, offset <= s.meta.size,
        !pendingConfirmation.contains(id)
      else { return }
      // On a live stream, packets sent before pause still arrive in order.
      // A replacement transport must start from the receiver's durable offset.
      s.sent = s.accepted ? max(s.sent, offset) : offset
      s.ack = offset
      s.accepted = true
      paused.remove(id)
      update(id, "progress")
      pump()
    case .ack(let id, let offset):
      guard let s = sending.first, s.meta.id == id, offset >= s.ack, offset <= s.sent else {
        return
      }
      s.ack = offset
      if !paused.contains(id) { update(id, "progress") }
      pump()
    case .complete(let id):
      guard let s = sending.first, s.meta.id == id else { return }
      progress?(s.meta, s.meta.size, "done", true, nil)
      approved.remove(id)
      sending.removeFirst()
      paused.remove(id)
      offer()
    case .pause(let id):
      guard incoming[id] != nil || sending.contains(where: { $0.meta.id == id }) else { return }
      paused.insert(id)
      update(id, "paused")
    case .cancel(let id): remove(id)
    }
  }
  public func receive(_ bytes: Data) {
    guard live, let p = try? FilePiece(data: bytes), let sink = incoming[p.id],
      !pendingConfirmation.contains(p.id)
    else { return }
    do {
      try sink.write(p)
      if sink.offset == sink.meta.size {
        try finish(sink)
      } else {
        send?(.ack(p.id, sink.offset))
        if !paused.contains(p.id) { update(p.id, "progress") }
      }
    } catch { cancel(p.id) }
  }
  private func finish(_ sink: FileSink) throws {
    let m = sink.meta
    let url = try sink.finish { try quarantine?($0) }
    incoming[m.id] = nil
    approved.remove(m.id)
    paused.remove(m.id)
    if completed.count >= 1000 { completed.removeAll() }
    completed[m.id] = m
    progress?(m, m.size, "done", false, url)
    send?(.complete(m.id))
  }
}
