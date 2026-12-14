import Foundation

public struct VideoPiece: Equatable {
  public static let header = 17, limit = 1180, chunk = 1176
  public let frameId: UInt32, index: Int, count: Int, flags: UInt8, capturedMs: UInt32,
    cropId: UInt32, payload: Data
  public var keyframe: Bool { flags & 1 != 0 }
  public var refresh: Bool { flags & 2 != 0 }
  public var ackReq: Bool { flags & 4 != 0 }
  public var data: Data {
    var d = frameId.bytes
    d.append(UInt16(index).bytes)
    d.append(UInt16(count).bytes)
    d.append(flags)
    d.append(capturedMs.bytes)
    d.append(cropId.bytes)
    d.append(payload)
    return d
  }
  public init(data: Data) throws {
    guard data.count > 17, data.count <= 1197 else { throw RemoteError.invalid }
    frameId = data.number(0)
    index = Int(data.number(4) as UInt16)
    count = Int(data.number(6) as UInt16)
    flags = data[data.startIndex + 8]
    capturedMs = data.number(9)
    cropId = data.number(13)
    payload = Data(data.dropFirst(17))
    guard (1...5400).contains(count), index < 2 * count else { throw RemoteError.invalid }
  }
  init(
    _ frameId: UInt32, _ index: Int, _ count: Int, _ flags: UInt8, _ capturedMs: UInt32,
    _ cropId: UInt32, _ payload: Data
  ) {
    self.frameId = frameId
    self.index = index
    self.count = count
    self.flags = flags
    self.capturedMs = capturedMs
    self.cropId = cropId
    self.payload = payload
  }
  func replacing(_ i: Int, _ bytes: Data) -> Self {
    Self(frameId, i, count, flags, capturedMs, cropId, bytes)
  }
  public static func split(
    _ bytes: Data, id: UInt32, flags: UInt8, capturedMs: UInt32, cropId: UInt32
  ) throws -> [Self] {
    let n = (bytes.count + chunk - 1) / chunk
    guard (1...5400).contains(n) else { throw RemoteError.invalid }
    return (0..<n).map {
      Self(id, $0, n, flags, capturedMs, cropId, Data(bytes.dropFirst($0 * chunk).prefix(chunk)))
    }
  }
}
public struct VideoFrame {
  public let header: VideoPiece, bytes: Data
}
// Both codecs use four-byte big-endian NAL lengths. Preserve parameter sets
// across LTR refreshes, but never carry them into another stream.
public struct VideoParameters {
  public private(set) var sets = [Data]()
  public init() {}
  public static func prefix(_ sets: [Data]) -> Data {
    var d = Data()
    for s in sets {
      d.append(UInt32(s.count).bytes)
      d.append(s)
    }
    return d
  }
  public mutating func extract(_ bytes: Data, hevc: Bool) throws -> Data {
    var pos = 0
    var nals = Data()
    var params = [Int: [Data]]()
    let types = hevc ? [32, 33, 34] : [7, 8]
    while pos < bytes.count {
      guard pos + 4 < bytes.count else { throw RemoteError.invalid }
      let n = Int(bytes.number(pos) as UInt32)
      guard n > 0, n <= bytes.count - pos - 4 else { throw RemoteError.invalid }
      let b = bytes[bytes.startIndex + pos + 4]
      let kind = Int(hevc ? (b >> 1) & 63 : b & 31)
      if types.contains(kind) {
        let set = Data(bytes.dropFirst(pos + 4).prefix(n))
        if params[kind]?.contains(set) != true {
          guard (params[kind]?.count ?? 0) < 256 else { throw RemoteError.invalid }
          params[kind, default: []].append(set)
        }
      } else if kind != (hevc ? 35 : 9) {
        nals.append(bytes.dropFirst(pos).prefix(4 + n))
      }
      pos += 4 + n
    }
    if params.count == types.count { sets = types.flatMap { params[$0] ?? [] } }
    guard !sets.isEmpty, !nals.isEmpty else { throw RemoteError.invalid }
    return nals
  }
}
