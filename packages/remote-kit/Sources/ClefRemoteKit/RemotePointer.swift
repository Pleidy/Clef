import Foundation

public enum RemotePointer: Equatable {
  case move(Float, Float, absolute: Bool, seq: UInt32)
  case scroll(Float, Float, phase: UInt8)
  public var data: Data {
    switch self {
    case .move(let x, let y, let a, let s):
      return Data([a ? 1 : 0]) + x.bitPattern.bytes + y.bitPattern.bytes + s.bytes
    case .scroll(let x, let y, let p):
      return Data([2, p]) + x.bitPattern.bytes + y.bitPattern.bytes
    }
  }
  public static func decode(_ data: Data) throws -> Self {
    guard let kind = data.first, kind <= 2, data.count == (kind == 2 ? 10 : 13) else {
      throw RemoteError.invalid
    }
    let i = kind == 2 ? 2 : 1
    let x = Float(bitPattern: data.number(i))
    let y = Float(bitPattern: data.number(i + 4))
    guard x.isFinite, y.isFinite, abs(x) < 32768, abs(y) < 32768 else { throw RemoteError.invalid }
    if kind == 2 { return .scroll(x, y, phase: data[data.startIndex + 1]) }
    return .move(x, y, absolute: kind == 1, seq: data.number(9))
  }
}
public struct RemoteCursor {
  public let x, y: Float, processedSeq: UInt32
  public init(_ x: Float, _ y: Float, _ seq: UInt32) {
    self.x = min(1, max(0, x))
    self.y = min(1, max(0, y))
    processedSeq = seq
  }
  public var data: Data { x.bitPattern.bytes + y.bitPattern.bytes + processedSeq.bytes }
  public init(data: Data) throws {
    guard data.count == 12 else { throw RemoteError.invalid }
    let x = Float(bitPattern: data.number(0))
    let y = Float(bitPattern: data.number(4))
    guard (0...1).contains(x), (0...1).contains(y) else { throw RemoteError.invalid }
    self.init(x, y, data.number(8))
  }
}
public struct Prediction {
  private var pending = [RemotePointer]()
  private var base = RemoteCursor(0, 0, 0)
  public init() {}
  public mutating func move(x: Float, y: Float, absolute: Bool, seq: UInt32, display: CGSize) {
    guard display.width > 0, display.height > 0 else { return }
    push(
      .move(
        absolute ? x : x / Float(display.width), absolute ? y : y / Float(display.height),
        absolute: absolute, seq: seq))
  }
  public var normalized: CGPoint { CGPoint(x: min(1, max(0, point.x)), y: min(1, max(0, point.y))) }
  public mutating func push(_ p: RemotePointer) {
    pending.append(p)
    if pending.count > 256 { pending.removeFirst() }
  }
  public mutating func align(_ cursor: RemoteCursor) {
    guard Int32(bitPattern: cursor.processedSeq &- base.processedSeq) >= 0 else { return }
    base = cursor
    pending.removeAll {
      if case .move(_, _, _, let seq) = $0 {
        return Int32(bitPattern: seq &- cursor.processedSeq) <= 0
      }
      return true
    }
  }
  public var point: CGPoint {
    var p = CGPoint(x: CGFloat(base.x), y: CGFloat(base.y))
    for case .move(let x, let y, let a, _) in pending {
      p = CGPoint(x: (a ? 0 : p.x) + CGFloat(x), y: (a ? 0 : p.y) + CGFloat(y))
    }
    return p
  }
}
