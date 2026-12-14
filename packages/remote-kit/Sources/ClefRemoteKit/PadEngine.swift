import CoreGraphics
import Foundation

public enum PadAction: Equatable {
  case move(Float, Float, absolute: Bool)
  case scroll(Float, Float, UInt8)
  case button(right: Bool, down: Bool, count: Int)
  case chord(RemoteChord)
  case pinch(scale: CGFloat, from: CGPoint, to: CGPoint)
}
public struct PadEngine {
  public enum Mode { case touch, trackpad }
  public var mode: Mode
  public var zoomed = false
  public init(mode: Mode = .trackpad) { self.mode = mode }
  private var span: CGFloat = 0, pinching = false
  private var fingers = 0, peak = 0, clicks = 1
  private var origin = CGPoint.zero, last = CGPoint.zero
  private var start = 0.0, time = 0.0, lastTap = -Double.infinity, suppress = -Double.infinity
  private var moved = false, drag = false, done = false, edge = false, scrolling = false
  private func button(_ down: Bool, _ right: Bool = false) -> PadAction {
    .button(right: right, down: down, count: right ? 1 : clicks)
  }
  public static func gain(_ speed: Double) -> Double {
    1 + 4.5 * min(1, max(0, (speed - 80) / 1400))
  }
  public mutating func cancel() -> [PadAction] {
    let result: [PadAction] = (drag ? [button(false)] : []) + (scrolling ? [.scroll(0, 0, 4)] : [])
    let preserveZoom = zoomed
    self = PadEngine(mode: mode)
    zoomed = preserveZoom
    return result
  }
  public mutating func tick(_ now: Double) -> [PadAction] {
    guard fingers == 1, peak == 1, !moved, !done, !drag, now - start >= 0.55 else { return [] }
    done = true
    return [button(true, true), button(false, true)]
  }
  // Contacts must retain their identity order across updates. Centroids do not depend on which finger went down first.
  public mutating func update(_ points: [CGPoint], size: CGSize, now: Double) -> [PadAction] {
    var out = [PadAction]()
    if points.isEmpty {
      guard fingers > 0 else { return [] }
      if drag {
        out.append(button(false))
      } else if scrolling {
        out.append(.scroll(0, 0, 4))
      } else if !done && !moved && now - start <= (mode == .touch && peak == 1 ? 0.30 : 0.4)
        && peak <= 2
      {
        out += [button(true, peak == 2), button(false, peak == 2)]
        if peak == 1 && clicks == 1 { lastTap = now } else { lastTap = -.infinity }
      }
      if peak > 1 { suppress = now + 0.22 }
      fingers = 0
      peak = 0
      return out
    }
    let n = points.count
    let p = CGPoint(
      x: points.map(\.x).reduce(0, +) / CGFloat(n), y: points.map(\.y).reduce(0, +) / CGFloat(n))
    func absolute() -> PadAction {
      .move(Float(p.x / max(1, size.width)), Float(p.y / max(1, size.height)), absolute: true)
    }
    let separation = n == 2 ? hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0
    if fingers != n {
      span = separation
      pinching = false
      if fingers == 0 {
        start = now
        moved = false
        drag = false
        done = n == 1 && now < suppress
        scrolling = false
        clicks = (now - lastTap <= 0.45 && n == 1) ? 2 : 1
        lastTap = -.infinity
        edge = mode == .trackpad && p.x >= size.width * 0.91
        if mode == .touch && n == 1 && !done { out.append(absolute()) }
      } else if drag {
        out.append(button(false))
        drag = false
        done = true
      }
      // A staggered landing can start as an edge scroll or a suppressed stray finger.
      if n > 1 && peak == 1 && now < suppress { done = false }
      if n == 3 && peak < 3 {
        if scrolling { out.append(.scroll(0, 0, 4)) }
        scrolling = false
        moved = false
        done = false
      }
      if n > 1 { clicks = 1 }
      peak = max(peak, n)
      fingers = n
      last = p
      origin = p
      time = now
      return out
    }
    guard !done, n == peak else { return out }
    let validSpan = span > 0 && separation > 0
    if mode == .touch, n == 2, !scrolling,
      zoomed
        || (validSpan
          && (pinching
            || abs(separation - span) > max(5, hypot(p.x - origin.x, p.y - origin.y) * 0.65)))
    {
      let action = PadAction.pinch(scale: validSpan ? separation / span : 1, from: last, to: p)
      pinching = true
      moved = true
      span = separation
      last = p
      time = now
      return [action]
    }
    let dx = p.x - last.x
    let dy = p.y - last.y
    let distance = hypot(p.x - origin.x, p.y - origin.y)
    guard moved || distance >= (mode == .touch ? (n == 1 ? 10 : 7) : 3) else { return tick(now) }
    let gain = Self.gain(hypot(dx, dy) / max(0.001, now - time))
    let firstMove = !moved
    moved = true
    last = p
    time = now
    if n == 3 {
      let x = p.x - origin.x
      let y = p.y - origin.y
      let key: String
      if abs(x) >= 40 && abs(x) > abs(y) * 1.15 {
        key = x > 0 ? "left" : "right"
      } else if abs(y) >= 40 && abs(y) > abs(x) * 1.15 {
        key = y < 0 ? "up" : "down"
      } else {
        return out
      }
      done = true
      out.append(.chord(RemoteChord(key, .control)))
    } else if n == 2 || (n == 1 && edge) {
      out.append(.scroll(n == 1 ? 0 : Float(dx), Float(dy), scrolling ? 2 : 1))
      scrolling = true
    } else if n == 1 {
      if !drag && (clicks == 2 || now - start >= 0.32 || mode == .touch)
        && firstMove
      {
        clicks = 1
        drag = true
        out.append(button(true))
      }
      out.append(
        mode == .touch ? absolute() : .move(Float(dx * gain), Float(dy * gain), absolute: false))
    }
    return out
  }
}
