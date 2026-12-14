import XCTest

@testable import ClefRemoteKit

final class PadEngineTests: XCTestCase {
  var pad = PadEngine()
  @discardableResult func touch(_ t: Double, _ x: Int = 0, _ n: Int = 1) -> [PadAction] {
    pad.update(
      Array(repeating: CGPoint(x: x, y: x), count: n), size: CGSize(width: 200, height: 200), now: t
    )
  }
  let left = PadAction.button(right: false, down: true, count: 1)
  let right = PadAction.button(right: true, down: true, count: 1)
  func testTapDoubleAndDrag() {
    touch(0)
    XCTAssertEqual(touch(0.1, 0, 0).first, left)
    touch(0.2)
    XCTAssertEqual(touch(0.3, 0, 0).first, .button(right: false, down: true, count: 2))
    touch(1)
    touch(1.1, 0, 0)
    touch(1.54)
    XCTAssertEqual(touch(1.56, 20).first, left)
    XCTAssertEqual(touch(1.6, 0, 0), [.button(right: false, down: false, count: 1)])
  }
  func testDragWindowAndMovement() {
    touch(0)
    touch(0.1, 0, 0)
    touch(0.56)
    XCTAssertEqual(touch(0.66, 5), [.move(5, 5, absolute: false)])
    XCTAssertTrue(touch(0.7, 0, 0).isEmpty)
    touch(1)
    XCTAssertTrue(pad.tick(1.54).isEmpty)
    XCTAssertEqual(touch(1.55, 0, 0), [])
  }
  func testScrollEndsOnCancellation() {
    touch(0, 0, 2)
    touch(0.1, 10, 2)
    XCTAssertEqual(touch(0.2, 15, 2), [.scroll(5, 5, 2)])
    XCTAssertEqual(pad.cancel(), [.scroll(0, 0, 4)])
    XCTAssertTrue(pad.cancel().isEmpty)
  }
  func testHoldAndSelection() {
    touch(0)
    XCTAssertEqual(pad.tick(0.6).first, right)
    XCTAssertTrue(touch(1, 0, 0).isEmpty)
    touch(2)
    XCTAssertEqual(touch(2.4, 4).first, left)
    XCTAssertEqual(pad.cancel().count, 1)
  }
  func testPinchAndTouchThresholds() {
    pad = PadEngine(mode: .touch)
    let size = CGSize(width: 200, height: 200)
    func pair(_ x: Int, _ t: Double) -> [PadAction] {
      pad.update([CGPoint(x: x, y: 50), CGPoint(x: 200 - x, y: 50)], size: size, now: t)
    }
    XCTAssertTrue(pair(60, 0).isEmpty)
    XCTAssertEqual(
      pair(20, 0.1), [.pinch(scale: 2, from: CGPoint(x: 100, y: 50), to: CGPoint(x: 100, y: 50))])
    XCTAssertTrue(touch(0.2, 0, 0).isEmpty)
    touch(1, 80)
    XCTAssertTrue(touch(1.1, 86).isEmpty)
    XCTAssertEqual(touch(1.29, 0, 0).first, left)
    touch(2, 70)
    XCTAssertTrue(touch(2.31, 0, 0).isEmpty)
    touch(3, 30, 2)
    XCTAssertEqual(touch(3.1, 40, 2), [.scroll(10, 10, 1)])
  }
  func testZoomedPanAndPinchNeverScroll() {
    pad = PadEngine(mode: .touch)
    pad.zoomed = true
    func move(_ x: Int, _ halfSpan: Int, _ time: Double) -> [PadAction] {
      pad.update(
        [CGPoint(x: x - halfSpan, y: 50), CGPoint(x: x + halfSpan, y: 50)],
        size: CGSize(width: 300, height: 200), now: time)
    }
    func pan(_ from: Int, _ to: Int, _ scale: CGFloat = 1) -> [PadAction] {
      [.pinch(scale: scale, from: CGPoint(x: from, y: 50), to: CGPoint(x: to, y: 50))]
    }
    XCTAssertEqual(move(60, 20, 0), [])
    XCTAssertEqual(move(61, 20, 0.01), pan(60, 61))
    XCTAssertEqual(move(102, 20, 0.02), pan(61, 102))
    XCTAssertEqual(move(150, 25, 0.03), pan(102, 150, 1.25))
    XCTAssertEqual(move(180, 0, 0.04), pan(150, 180))
    XCTAssertEqual(move(190, 20, 0.05), pan(180, 190))
    XCTAssertEqual(touch(0.06, 0, 0), [])
    pad.zoomed = false
    XCTAssertEqual(move(60, 20, 0.4), [])
    XCTAssertEqual(move(80, 20, 0.5), [.scroll(20, 0, 1)])
  }
  func testMulti() {
    touch(0, 0, 2)
    touch(0.05)
    XCTAssertEqual(touch(0.1, 0, 0).first, right)
    touch(0.2)
    XCTAssertTrue(touch(0.25, 0, 0).isEmpty)
    touch(0.4, 0, 2)
    XCTAssertEqual(touch(0.5, 10, 2), [.scroll(10, 10, 1)])
    XCTAssertEqual(touch(0.6, 0, 0), [.scroll(0, 0, 4)])
  }
  func testThreeFingerAxesAndRapidRepeats() {
    var t = 0.0
    func update(_ n: Int, _ x: Int = 0, _ y: Int = 0) -> [PadAction] {
      t += 0.012
      return pad.update(
        Array(repeating: CGPoint(x: 100 + x, y: 100 + y), count: n),
        size: CGSize(width: 300, height: 300), now: t)
    }
    for (x, y, key) in [(42, 6, "left"), (-42, 4, "right"), (4, -40, "up"), (-6, 41, "down")] {
      XCTAssertEqual(update(1), [])
      XCTAssertEqual(update(2), [])
      XCTAssertEqual(update(2, 5, 1), [.scroll(5, 1, 1)])
      XCTAssertEqual(update(3), [.scroll(0, 0, 4)])
      XCTAssertEqual(update(3, x / 2, y / 2), [])
      XCTAssertEqual(update(3, x, y), [.chord(RemoteChord(key, .control))])
      XCTAssertEqual(update(3, 80, 1), [])
      XCTAssertEqual(update(2), [])
      XCTAssertEqual(update(1), [])
      XCTAssertEqual(update(0), [])
    }
    XCTAssertEqual(update(3), [])
    XCTAssertEqual(update(3, 68, 65), [])
    XCTAssertEqual(update(3, 70, 5), [.chord(RemoteChord("left", .control))])
    XCTAssertEqual(update(0), [])
    XCTAssertEqual(update(1), [])
    XCTAssertEqual(update(0), [])
  }
  func testEdgeTouchAndSpeed() {
    touch(0, 182)
    XCTAssertEqual(touch(0.1, 190), [.scroll(0, 8, 1)])
    XCTAssertEqual(PadEngine.gain(0), 1)
    XCTAssertEqual(PadEngine.gain(2000), 5.5)
    pad = PadEngine(mode: .touch)
    XCTAssertEqual(touch(1, 100), [.move(0.5, 0.5, absolute: true)])
    XCTAssertEqual(touch(1.1, 110).first, left)
  }
}
