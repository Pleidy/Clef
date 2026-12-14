import CryptoKit
import Foundation

public enum RemoteError: Error { case invalid, replay, unauthorized, disconnected }
public struct Offer: Codable {
  public let v: Int, host: String, id: String, eph: Data
}
public struct Answer: Codable {
  public let v: Int, eph: Data, proof: Data
}
public struct RemoteCrypto {
  typealias DH = Curve25519.KeyAgreement
  private let key: DH.PrivateKey
  public init(seed: Data? = nil) throws {
    key = try seed.map { try DH.PrivateKey(rawRepresentation: $0) } ?? DH.PrivateKey()
  }
  public static func derive(_ key: Data, host: String, id: String) -> Data {
    HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: key), salt: Data(host.utf8),
      info: Data(("com.clef.remote.v1/device-key/" + id).utf8), outputByteCount: 32
    ).withUnsafeBytes { Data($0) }
  }
  public func offer(host: String, id: String) -> Offer {
    Offer(v: 1, host: host, id: id, eph: key.publicKey.rawRepresentation)
  }
  private func transcript(_ o: Offer, _ eph: Data) -> Data {
    Data(SHA256.hash(data: Data(("clef-remote-1" + o.host + o.id).utf8) + o.eph + eph))
  }
  private func channel(_ peer: Data, _ auth: Data, _ hash: Data, phone: Bool) throws
    -> RemoteChannel
  {
    guard auth.count == 32 else { throw RemoteError.invalid }
    let shared = try key.sharedSecretFromKeyAgreement(with: DH.PublicKey(rawRepresentation: peer))
    let bytes = shared.hkdfDerivedSymmetricKey(
      using: SHA256.self, salt: auth, sharedInfo: hash, outputByteCount: 64
    ).withUnsafeBytes { Data($0) }
    let a = SymmetricKey(data: bytes.prefix(32))
    let b = SymmetricKey(data: bytes.suffix(32))
    return RemoteChannel(send: phone ? a : b, receive: phone ? b : a)
  }
  public func accept(_ o: Offer, auth: Data) throws -> (Answer, RemoteChannel) {
    guard o.v == 1 else { throw RemoteError.invalid }
    let eph = key.publicKey.rawRepresentation
    let hash = transcript(o, eph)
    let proof = HMAC<SHA256>.authenticationCode(
      for: Data("host".utf8) + hash, using: SymmetricKey(data: auth))
    return (
      Answer(v: 1, eph: eph, proof: Data(proof)), try channel(o.eph, auth, hash, phone: false)
    )
  }
  public func finish(_ o: Offer, _ a: Answer, auth: Data) throws -> RemoteChannel {
    let hash = transcript(o, a.eph)
    guard a.v == 1,
      HMAC<SHA256>.isValidAuthenticationCode(
        a.proof, authenticating: Data("host".utf8) + hash, using: SymmetricKey(data: auth))
    else { throw RemoteError.unauthorized }
    return try channel(a.eph, auth, hash, phone: true)
  }
  public static func relayHandshake(_ data: Data, auth: Data, session: Data, open: Bool) throws
    -> Data
  {
    guard session.count == 16 else { throw RemoteError.invalid }
    let key = SymmetricKey(
      data: HMAC<SHA256>.authenticationCode(
        for: Data("clef-remote/v1/relay-handshake".utf8) + session, using: SymmetricKey(data: auth))
    )
    if open { return try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: data), using: key) }
    return try ChaChaPoly.seal(data, using: key).combined
  }
}

// One owner queue per session. Commit receive state only after tag verification.
public final class RemoteChannel {
  private let send, receive: SymmetricKey
  private var tx: UInt64 = 0, rx: UInt64 = 0, packet: UInt64 = 1, highest: UInt64 = 0,
    bits: UInt64 = 0
  init(send: SymmetricKey, receive: SymmetricKey) {
    self.send = send
    self.receive = receive
  }
  private func nonce(_ lossy: Bool, _ n: UInt64) throws -> ChaChaPoly.Nonce {
    try ChaChaPoly.Nonce(data: UInt32(lossy ? 1 : 0).bytes + n.bytes)
  }
  public func seal(_ data: Data, lossy: Bool = false) throws -> Data {
    let n = lossy ? packet : tx
    guard n < UInt64.max else { throw RemoteError.invalid }
    let box = try ChaChaPoly.seal(data, using: send, nonce: nonce(lossy, n))
    if lossy { packet += 1 } else { tx += 1 }
    return (lossy ? n.bytes : Data()) + box.ciphertext + box.tag
  }
  public func open(_ data: Data, lossy: Bool = false) throws -> Data {
    guard data.count >= (lossy ? 24 : 16) else { throw RemoteError.invalid }
    let n: UInt64 = lossy ? data.number(0) : rx
    guard n < UInt64.max else { throw RemoteError.invalid }
    if lossy
      && (n == 0 || (n <= highest && (highest - n >= 64 || bits & (1 << (highest - n)) != 0)))
    {
      throw RemoteError.replay
    }
    let box = try ChaChaPoly.SealedBox(
      nonce: nonce(lossy, n), ciphertext: data.dropFirst(lossy ? 8 : 0).dropLast(16),
      tag: data.suffix(16))
    let plain = try ChaChaPoly.open(box, using: receive)
    if !lossy {
      rx += 1
    } else if n > highest {
      bits = (bits << (n - highest)) | 1
      highest = n
    } else {
      bits |= 1 << (highest - n)
    }
    return plain
  }
  public func datagram(_ data: Data, session: UInt32) throws -> Data {
    try session.bytes + seal(data, lossy: true)
  }
  public func unpack(_ data: Data, session: UInt32) throws -> Data {
    guard data.starts(with: session.bytes) else { throw RemoteError.invalid }
    return try open(Data(data.dropFirst(4)), lossy: true)
  }
}
