import CoreGraphics
import Foundation

public struct RemoteDisplay: Codable, Equatable {
  public let id: UInt32, name: String, frame: CGRect, scale: Double, isMain: Bool
  public init(id: UInt32, name: String, frame: CGRect, scale: Double, isMain: Bool) {
    self.id = id
    self.name = name
    self.frame = frame
    self.scale = scale
    self.isMain = isMain
  }
  public func cursor(_ p: CGPoint, seq: UInt32) -> RemoteCursor {
    RemoteCursor(
      Float(min(1, max(0, (p.x - frame.minX) / frame.width))),
      Float(min(1, max(0, (p.y - frame.minY) / frame.height))), seq)
  }
  public func point(_ x: Float, _ y: Float) -> CGPoint {
    CGPoint(
      x: frame.minX + min(frame.width - 1, max(0, CGFloat(x) * frame.width)),
      y: frame.minY + min(frame.height - 1, max(0, CGFloat(y) * frame.height)))
  }
}
public struct DisplayTopology {
  public private(set) var screens: [RemoteDisplay] = []
  public private(set) var selected: RemoteDisplay?
  public private(set) var pinned: UInt32?
  private var pending: UInt32?, since = 0.0
  public init() {}
  public mutating func replace(_ list: [RemoteDisplay]) {
    screens = list.filter { !$0.frame.isEmpty }
    if !screens.contains(where: { $0.id == pinned }) { pinned = nil }
    selected =
      screens.first { $0.id == (pinned ?? selected?.id) } ?? screens.first { $0.isMain }
      ?? screens.first
    pending = nil
  }
  public mutating func pin(_ id: UInt32?) {
    if let id {
      guard let d = screens.first(where: { $0.id == id }) else { return }
      selected = d
    }
    pinned = id
    pending = nil
  }
  @discardableResult public mutating func follow(_ point: CGPoint, now: Double) -> Bool {
    guard pinned == nil, let next = screens.first(where: { $0.frame.contains(point) }),
      next.id != selected?.id
    else {
      pending = nil
      return false
    }
    if pending != next.id {
      pending = next.id
      since = now
    }
    let r = next.frame
    if now - since < 0.150
      && min(point.x - r.minX, r.maxX - point.x, point.y - r.minY, r.maxY - point.y) < 20
    {
      return false
    }
    pending = nil
    selected = next
    return true
  }
}
public struct ScreenCrop: Codable, Equatable {
  public static let full = CGRect(x: 0, y: 0, width: 1, height: 1)
  public let rect: CGRect, id: UInt32
  public init(_ rect: CGRect = full, id: UInt32 = 0) {
    let r = rect.intersection(Self.full)
    self.rect = r.width >= 0.05 && r.height >= 0.05 ? r : Self.full
    self.id = id
  }
}
public struct ScreenRequest: Codable, Equatable {
  public let codecs: [String], quality: String?, route: RemoteRoute, fps: Int
  public init(
    codecs: [String] = ["hevc", "h264"], quality: String? = nil, route: RemoteRoute, fps: Int = 120
  ) {
    self.codecs = codecs
    self.quality = quality
    self.route = route
    self.fps = fps
  }
}
