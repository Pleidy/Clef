import Foundation

public struct RemoteReconnect {
  public enum Resume: Equatable {
    case probe(Double)
    case race, connect
  }
  public private(set) var attempts = 0
  private var background: Double?
  private var cell: Bool?
  public init() {}
  public mutating func retry() -> Double {
    defer { attempts = min(4, attempts + 1) }
    return [0.4, 0.8, 1.5, 3, 5][attempts]
  }
  public mutating func connected() { attempts = 0 }
  public mutating func suspend(_ now: Double) { background = now }
  public mutating func resume(_ now: Double, live: Bool, relay: Bool) -> Resume {
    defer { background = nil }
    guard live else { return .connect }
    if now - (background ?? now) < 10 { return .probe(1.2) }
    return relay ? .probe(0.8) : .race
  }
  public mutating func changed(cellular: Bool) -> Bool {
    defer { cell = cellular }
    return cell.map { $0 != cellular } ?? false
  }
}
