import CryptoKit
import Foundation
import Network

public struct RelayConfig: Codable, Equatable {
  public let address: String, roomId: String
  public var url: URL? {
    guard var u = URLComponents(string: address), u.scheme?.lowercased() == "wss", u.host != nil,
      u.user == nil, u.password == nil, u.query == nil, u.fragment == nil
    else { return nil }
    u.path = "/clef-remote"
    return u.url
  }
}
public struct RelayCredential: Decodable {
  public let deploymentId: String, roomId: String, deviceId: String, generation: Int,
    expiresAt: Int, ticket: String, deviceKey: String
  public func response(nonce: String, now: Int) throws -> [String: Any] {
    let valid = now < expiresAt
    let secret = valid ? ticket : deviceKey
    guard secret.utf8.count == 64, secret.allSatisfy({ $0.isHexDigit }) else {
      throw RemoteError.invalid
    }
    var key = Data()
    for i in stride(from: 0, to: 64, by: 2) {
      guard let b = UInt8(secret.dropFirst(i).prefix(2), radix: 16) else {
        throw RemoteError.invalid
      }
      key.append(b)
    }
    defer { key.resetBytes(in: 0..<key.count) }
    let type = valid ? "auth" : "renew"
    let data = try JSONSerialization.data(
      withJSONObject: ["clef-relay/v1", type, nonce], options: .withoutEscapingSlashes)
    let proof = HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: key)).map {
      String(format: "%02x", $0)
    }.joined()
    var reply: [String: Any] = [
      "type": type, "role": "phone", "deviceId": deviceId, "generation": generation,
      "deploymentId": deploymentId, "roomId": roomId, "proof": proof,
    ]
    if valid { reply["expiresAt"] = expiresAt }
    return reply
  }
}
public struct PhoneRelay: Decodable { public let config: RelayConfig, credential: RelayCredential }
public final class RemoteRelay {
  public typealias Sign = (String, String, @escaping ([String: Any]?) -> Void) -> Void
  private let task: URLSessionWebSocketTask
  private let sign: Sign
  private let auth: Data
  private let computer: Bool
  private var high = [Data](), video = [Data](), inFlight = false, closeAfterWrite = false
  private var started = 0.0, bytes = 0
  private var closed = false, challenged = false, ready = false
  public private(set) var link: RemoteLink?
  public var onPeer: ((RemoteLink) -> Void)?
  public var revoked: Bool { task.closeReason == Data("revoked".utf8) }
  public var onClose: ((Int) -> Void)?
  public var onReady: ((Int) -> Void)?
  public var congested: Bool {
    bytes > 512 * 1024 || (inFlight && ProcessInfo.processInfo.systemUptime - started > 1.5)
  }
  public init?(config: RelayConfig, auth: Data, computer: Bool, sign: @escaping Sign) {
    guard let url = config.url else { return nil }
    task = URLSession.shared.webSocketTask(with: url)
    task.maximumMessageSize = 256 * 1024
    self.auth = auth
    self.sign = sign
    self.computer = computer
  }
  public func start() {
    task.resume()
    read()
    DispatchQueue.main.asyncAfter(deadline: .now() + 7) { [weak self] in
      if self?.ready == false { self?.close() }
    }
  }
  public func close() {
    guard !closed else { return }
    closed = true
    let code = task.closeCode.rawValue
    task.cancel(with: .normalClosure, reason: nil)
    let old = link
    link = nil
    high = []
    video = []
    onClose?(code)
    old?.end()
  }
  private func read() {
    task.receive { [weak self] result in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        do {
          switch try result.get() {
          case .string(let s): try self.message(s)
          case .data(let d):
            let (priority, id, payload) = try RemoteFrame.split(d)
            guard let link = self.link, link.id == id else { break }
            try link.deliver(payload, lossy: priority == 1)
          @unknown default: throw RemoteError.invalid
          }
          if !self.closed { self.read() }
        } catch { self.close() }
      }
    }
  }
  private func message(_ text: String) throws {
    guard text.utf8.count <= 1024,
      let m = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
    else { throw RemoteError.invalid }
    switch m["type"] as? String {
    case "challenge" where !challenged:
      guard let deployment = m["deploymentId"] as? String, let nonce = m["nonce"] as? String else {
        throw RemoteError.invalid
      }
      challenged = true
      sign(deployment, nonce) { [weak self] reply in
        guard let self, !self.closed else { return }
        guard let reply, let data = try? JSONSerialization.data(withJSONObject: reply),
          data.count <= 1024
        else { return self.close() }
        self.task.send(.string(String(decoding: data, as: UTF8.self))) { [weak self] error in
          if error != nil { DispatchQueue.main.async { self?.close() } }
        }
      }
    case "ready" where challenged && !ready:
      guard m["role"] as? String == (computer ? "computer" : "phone") else {
        throw RemoteError.invalid
      }
      ready = true
      if computer {
        guard let n = m["revokedThrough"] as? Int else { throw RemoteError.invalid }
        onReady?(n)
        return
      }
      try replace(m)
    case "peer" where ready && computer:
      if m["online"] as? Bool == true { try replace(m) } else { detach() }
    default: throw RemoteError.invalid
    }
  }
  private func detach() {
    let old = link
    link = nil
    high = []
    video = []
    bytes = 0
    closeAfterWrite = false
    old?.end()
  }
  private func replace(_ m: [String: Any]) throws {
    guard let s = m["sessionId"] as? String, let id = UUID(uuidString: s) else {
      throw RemoteError.invalid
    }
    detach()
    let peer = RemoteLink(self, id: withUnsafeBytes(of: id.uuid) { Data($0) }, auth: auth)
    link = peer
    onPeer?(peer)
  }
  fileprivate func send(_ data: Data, link: RemoteLink, video lossy: Bool, close: Bool) {
    guard !closed, self.link === link, !closeAfterWrite else { return }
    guard let frame = try? RemoteFrame.relay(data, priority: lossy ? 1 : 0, session: link.id),
      frame.count <= 256 * 1024
    else { return self.close() }
    if lossy {
      if congested { return }
      video.append(frame)
    } else {
      if bytes > 2 * 1024 * 1024 { return self.close() }
      high.append(frame)
    }
    bytes += frame.count
    closeAfterWrite = close
    flush()
  }
  private func flush() {
    guard !closed, !inFlight else { return }
    if high.isEmpty && closeAfterWrite { return close() }
    guard !high.isEmpty || !video.isEmpty else { return }
    let frame = !high.isEmpty ? high.removeFirst() : video.removeFirst()
    bytes -= frame.count
    inFlight = true
    started = ProcessInfo.processInfo.systemUptime
    task.send(.data(frame)) { [weak self] error in
      DispatchQueue.main.async {
        guard let self else { return }
        self.inFlight = false
        if error != nil { self.close() } else { self.flush() }
      }
    }
  }
}

// Relay and direct links expose identical plaintext handshake boundaries.
// Only the video lane may bypass the ordered channel.
public final class RemoteLink {
  public let direct: NWConnection?
  fileprivate weak var relay: RemoteRelay?
  fileprivate let id: Data, auth: Data
  public var relayed: Bool { direct == nil }
  public var congested: Bool { relay?.congested ?? false }
  private var receive: ((Data?) -> Void)?
  private var pending = [Data]()
  private var established = false, ended = false
  public var video: ((Data) -> Void)?
  public init(_ c: NWConnection) {
    direct = c
    id = Data()
    auth = Data()
  }
  fileprivate init(_ owner: RemoteRelay, id: Data, auth: Data) {
    direct = nil
    relay = owner
    self.id = id
    self.auth = auth
  }
  public func cancel() {
    direct?.cancel()
    if relay?.link === self { relay?.close() }
    end()
  }
  fileprivate func end() {
    ended = true
    pending.removeAll()
    let callback = receive
    receive = nil
    callback?(nil)
  }
  public func readFrame(established: Bool, then: @escaping (Data?) -> Void) {
    if let direct { return direct.readFrame(established: established, then: then) }
    guard !ended else { return then(nil) }
    self.established = established
    if !pending.isEmpty {
      let next = pending.removeFirst()
      do {
        let payload = established ? next : try protectHandshake(next, open: true)
        return then(payload)
      } catch {
        cancel()
        return then(nil)
      }
    }
    receive = then
  }
  public func protectHandshake(_ data: Data, open: Bool) throws -> Data {
    let result = try RemoteCrypto.relayHandshake(data, auth: auth, session: id, open: open)
    guard (open ? result : data).count <= 1024 else { throw RemoteError.invalid }
    return result
  }
  fileprivate func deliver(_ data: Data, lossy: Bool) throws {
    if lossy {
      video?(data)
      return
    }
    guard let callback = receive else {
      guard pending.count < 64 else { throw RemoteError.invalid }
      pending.append(data)
      return
    }
    let payload = established ? data : try protectHandshake(data, open: true)
    receive = nil
    callback(payload)
  }
  public func writeFrame(_ data: Data, established: Bool, close: Bool = false, video: Bool = false)
  {
    if let direct { return direct.writeFrame(data, established: established, close: close) }
    guard let payload = established ? data : try? protectHandshake(data, open: false) else {
      return cancel()
    }
    relay?.send(payload, link: self, video: video, close: close)
  }
}
