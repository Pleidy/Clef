import Foundation

public enum VideoFeedback: Equatable {
  // Empty NACK requests a completely missing frame.
  case nack(UInt32, [Int])
  case ack(UInt32, UInt64)
  case lost(UInt32)
  public var data: Data {
    switch self {
    case .ack(let id, let mask): return Data([6, 1]) + id.bytes + mask.bytes
    case .lost(let id): return Data([6, 2]) + id.bytes
    case .nack(let id, let indices):
      var data = Data([6, 0]) + id.bytes
      for i in indices { data.append(UInt16(clamping: i).bytes) }
      return data
    }
  }
  public init(data: Data) throws {
    guard data.first == 6, data.count >= 6 else { throw RemoteError.invalid }
    let id: UInt32 = data.number(2)
    switch data[data.startIndex + 1] {
    case 0 where data.count % 2 == 0 && data.count <= 10806:
      self = .nack(
        id, stride(from: 6, to: data.count, by: 2).map { Int(data.number($0) as UInt16) })
    case 1 where data.count == 14: self = .ack(id, data.number(6))
    case 2 where data.count == 6: self = .lost(id)
    default: throw RemoteError.invalid
    }
  }
}
public struct VideoACK {
  public private(set) var latest: UInt32 = 0, mask: UInt64 = 0
  public init() {}
  public mutating func decoded(_ id: UInt32) {
    let delta = Int32(bitPattern: id &- latest)
    if delta > 0 || mask == 0 {
      mask = (mask << max(0, delta)) | 1
      latest = id
    } else if delta > -64 {
      mask |= 1 << (-delta)
    }
  }
  public var feedback: VideoFeedback { .ack(latest, mask) }
}
public enum VideoFEC {
  public static func group(loss: Double, rtt: Double) -> Int {
    guard rtt >= 30 else { return 0 }
    return loss > 0.05 ? 4 : loss > 0.01 ? 8 : loss > 0.002 ? 16 : 0
  }
  private static func xor(_ data: Data, _ buffer: inout [UInt8]) {
    data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
      for i in 0..<bytes.count { buffer[i] ^= bytes[i] }
    }
  }
  public static func parity(_ pieces: [VideoPiece], group: Int) -> [VideoPiece] {
    guard group > 0, let first = pieces.first, pieces.count == first.count else { return [] }
    let groups = (pieces.count + group - 1) / group
    return (0..<groups).compactMap { g in
      var length: UInt16 = 0
      var buffer = [UInt8](repeating: 0, count: VideoPiece.chunk)
      for i in stride(from: g, to: pieces.count, by: groups) {
        let data = pieces[i].payload
        guard data.count <= buffer.count else { return nil }
        length ^= UInt16(data.count)
        xor(data, &buffer)
      }
      return first.replacing(first.count + g, UInt16(groups).bytes + length.bytes + Data(buffer))
    }
  }
  static func recover(_ p: VideoPiece, _ data: [Int: Data]) -> (Int, Data)? {
    guard p.payload.count == VideoPiece.limit else { return nil }
    let groups = Int(p.payload.number(0) as UInt16)
    let g = p.index - p.count
    guard g >= 0, g < groups, groups <= p.count else { return nil }
    let indices = stride(from: g, to: p.count, by: groups)
    var missing: Int?
    for i in indices where data[i] == nil {
      if missing != nil { return nil }
      missing = i
    }
    guard let missing else { return nil }
    var length: UInt16 = p.payload.number(2)
    var buffer = Array(p.payload.dropFirst(4))
    for i in indices {
      if let part = data[i] {
        guard part.count <= buffer.count else { return nil }
        length ^= UInt16(part.count)
        xor(part, &buffer)
      }
    }
    guard (1...buffer.count).contains(Int(length)) else { return nil }
    return (missing, Data(buffer.prefix(Int(length))))
  }
}
private final class Assembly {
  let start: Double
  var lastArrival: Double
  var header: VideoPiece?
  var pieces = [Int: Data](), parity = [Int: VideoPiece]()
  var attempts = 0, last = -Double.infinity
  init(_ now: Double) {
    start = now
    lastArrival = now
  }
  func insert(_ p: VideoPiece) {
    if let h = header,
      h.count != p.count || h.cropId != p.cropId || h.flags != p.flags
        || h.capturedMs != p.capturedMs
    {
      return
    }
    if header == nil || p.index == 0 { header = p }
    if p.index < p.count { pieces[p.index] = p.payload } else { parity[p.index] = p }
  }
  // Delay parity work to the drain boundary. Reordered data packets from
  // this receive batch must not be counted as packet loss.
  func repair() -> Int {
    guard !complete, !parity.isEmpty else { return 0 }
    var count = 0
    for (i, check) in parity {
      if let (index, data) = VideoFEC.recover(check, pieces) {
        pieces[index] = data
        parity[i] = nil
        count += 1
      }
    }
    return count
  }
  var complete: Bool { header?.count == pieces.count }
  func assemble() -> VideoFrame {
    var bytes = Data()
    for i in 0..<pieces.count { bytes.append(pieces[i]!) }
    return VideoFrame(header: header!, bytes: bytes)
  }
}
public final class VideoReceiver {
  private var frames = [UInt32: Assembly]()
  private var expected: UInt32
  private var waiting = false, lastLost = -Double.infinity
  public private(set) var recovered = 0, lost = 0, received = 0, requested = 0
  public init(first: UInt32 = 1) { expected = first }
  // A reliable watermark makes a fully lost last frame detectable even on a static desktop.
  public func noteTail(_ id: UInt32, now: Double) {
    let distance = id &- expected
    guard !waiting, distance <= 32 else { return }
    for offset in 0...distance where frames[expected &+ offset] == nil {
      frames[expected &+ offset] = Assembly(now)
    }
  }
  public func ingest(_ p: VideoPiece, now: Double) {
    let delta = Int32(bitPattern: p.frameId &- expected)
    guard delta >= 0 else { return }
    if delta > 32 {
      frames.removeAll()
      expected = p.frameId
      waiting = true
      lastLost = -.infinity
    }
    if !waiting {
      var i = expected
      while i != p.frameId {
        if frames[i] == nil { frames[i] = Assembly(now) }
        i &+= 1
      }
    } else if !p.keyframe && !p.refresh {
      return
    }
    let a = frames[p.frameId] ?? Assembly(now)
    frames[p.frameId] = a
    if p.index < p.count && a.pieces[p.index] == nil {
      received += 1
      if a.attempts == 0 { a.lastArrival = now }
    }
    a.insert(p)
  }
  // All time values in milliseconds. Never pass inter frames across a broken reference chain.
  public func poll(now: Double, rtt: Double, feedback: (VideoFeedback) -> Void) -> [VideoFrame] {
    var out = [VideoFrame]()
    let interval = max(12, 1.5 * rtt)
    let limit = min(150, max(40, 3 * rtt + 20))
    if waiting {
      if let id = frames.keys.filter({
        frames[$0]?.header?.keyframe == true || frames[$0]?.header?.refresh == true
      }).min(by: { $0 &- expected < $1 &- expected }) {
        expected = id
        waiting = false
      } else {
        if now - lastLost > max(150, 3 * rtt) {
          feedback(.lost(expected))
          lastLost = now
        }
        return []
      }
    }
    for frame in frames.values { recovered += frame.repair() }
    while let a = frames[expected] {
      if a.complete {
        out.append(a.assemble())
        frames[expected] = nil
        expected &+= 1
        continue
      }
      if now - a.start >= limit && (frames.count > 1 || now - a.lastArrival >= 4) {
        lost += 1
        let id = expected
        expected &+= 1
        waiting = true
        lastLost = now
        frames = frames.filter {
          Int32(bitPattern: $0.key &- expected) >= 0
            && ($0.value.header?.keyframe == true || $0.value.header?.refresh == true)
        }
        feedback(.lost(id))
        break
      }
      break
    }
    for (id, a) in frames
    where !a.complete && now - a.lastArrival >= 4 && now - a.last >= interval && a.attempts < 4 {
      let missing = (0..<(a.header?.count ?? 0)).filter { a.pieces[$0] == nil }
      if a.attempts == 0 { requested += max(1, missing.count) }
      a.attempts += 1
      a.last = now
      feedback(.nack(id, missing))
    }
    return out
  }
}
public struct VideoCache {
  private var entries = [(time: Double, pieces: [VideoPiece], size: Int)]()
  public private(set) var size = 0
  public init() {}
  public mutating func expire(_ now: Double) {
    while let first = entries.first, now - first.time >= 1000 || size > 6 * 1024 * 1024 {
      size -= entries.removeFirst().size
    }
  }
  public mutating func insert(_ pieces: [VideoPiece], now: Double) {
    guard !pieces.isEmpty else { return }
    let n = pieces.reduce(0) { $0 + 17 + $1.payload.count }
    size += n
    entries.append((now, pieces, n))
    expire(now)
  }
  public mutating func resend(_ id: UInt32, _ indices: [Int], now: Double) -> [VideoPiece] {
    expire(now)
    guard let all = entries.first(where: { $0.pieces.first?.frameId == id })?.pieces else {
      return []
    }
    return indices.isEmpty ? all : indices.compactMap { all.indices.contains($0) ? all[$0] : nil }
  }
}
