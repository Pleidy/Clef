import Foundation

public enum RemoteRoute: String, Codable { case lan, wifi, cellular }
public struct RemoteBitrate {
  public let width, ceiling, maximumFPS: Int, route: RemoteRoute
  public private(set) var bps: Int
  private var baseline = 0.0, until = 0.0
  private var history = [Double]()
  public init(route: RemoteRoute, native: Int, fps: Int, quality: String) {
    self.route = route
    let profile: (Int, Int, Int)
    switch route {
    case .lan: profile = (native, 20_000_000, 120)
    case .wifi: profile = (1800, 4_000_000, 30)
    case .cellular: profile = (1440, 2_000_000, 24)
    }
    let saver = quality == "saver"
    let balanced = quality == "balanced"
    width = max(2, min(native, saver ? 1280 : balanced ? min(profile.0, 1920) : profile.0) / 2 * 2)
    ceiling = saver ? 1_000_000 : balanced ? min(profile.1, 4_000_000) : profile.1
    maximumFPS = min(max(1, fps), saver ? 15 : balanced ? min(60, profile.2) : profile.2)
    bps = route == .lan ? ceiling : ceiling / 2
  }
  public func fps(idle: Bool) -> Int {
    idle && route != .lan ? min(5, maximumFPS) : min(maximumFPS, max(1, bps / 30000))
  }
  public mutating func report(loss: Double, rtt: Double, rxBps: Int, backlog: Bool, now: Double) {
    history.append(loss)
    if history.count > 5 { history.removeFirst() }
    let congested =
      backlog || (baseline > 0 && rtt > baseline * 1.45 + 8)
      || history.reduce(0, +) / Double(history.count) > 0.05
    if rtt > 0 { baseline = baseline == 0 ? rtt : baseline * 0.85 + rtt * 0.15 }
    if congested {
      until = now + 30
      bps = max(300_000, min(bps * 7 / 10, rxBps > 0 ? rxBps : ceiling))
    } else {
      let cap = now < until ? ceiling * 9 / 10 : ceiling
      bps = min(cap, bps + max(60_000, bps / 10))
    }
  }
}
public struct StillRefinement {
  private var changed = 0.0, step = 0
  public init() {}
  public mutating func motion(_ now: Double) {
    changed = now
    step = 0
  }
  public mutating func next(_ now: Double) -> Int? {
    guard step < 4, now - changed >= [0.18, 0.4, 0.8, 1.4][step] else { return nil }
    defer { step += 1 }
    return [31, 28, 25, 22][step]
  }
}
