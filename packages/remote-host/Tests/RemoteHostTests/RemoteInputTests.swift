import AppKit
import ClefRemoteKit
import XCTest

@testable import RemoteHost

final class RemoteInputTests: XCTestCase {
  func testSymbolicShortcuts() {
    let settings: [String: Any] = [
      "32": ["enabled": false], "79": ["enabled": false], "81": ["enabled": false],
      "33": ["enabled": true, "value": ["parameters": [65535, 13, 0x120000]]],
    ]
    typealias Shortcut = RemoteInput.Shortcut
    XCTAssertEqual(Shortcut.resolve("up", settings: settings), .missionControl)
    XCTAssertEqual(Shortcut.resolve("left", settings: settings), .key(123, .control, warn: true))
    XCTAssertEqual(Shortcut.resolve("right", settings: settings), .key(124, .control, warn: true))
    XCTAssertEqual(
      Shortcut.resolve("down", settings: settings), .key(13, [.command, .shift], warn: false))
    XCTAssertEqual(Shortcut.resolve("up", settings: [:]), .key(126, .control, warn: false))
  }

  func testModifierOrderAndStickyRestoration() {
    var events = [CGEvent]()
    let input = RemoteInput { events.append($0) }
    input.mods(.shift)
    input.chord(RemoteChord("left", .control))
    XCTAssertEqual(input.stickyMods, .shift)
    input.mods([])
    XCTAssertEqual(
      events.map(\.type),
      [
        .flagsChanged, .flagsChanged, .keyDown, .keyUp, .flagsChanged, .flagsChanged,
      ])
    XCTAssertEqual(
      events.map { $0.getIntegerValueField(.keyboardEventKeycode) }, [56, 59, 123, 123, 59, 56])
    let arrow: CGEventFlags = [.maskControl, .maskShift, .maskNumericPad, .maskSecondaryFn]
    XCTAssertEqual(
      events.map(\.flags), [.maskShift, [.maskShift, .maskControl], arrow, arrow, .maskShift, []])
  }
}
