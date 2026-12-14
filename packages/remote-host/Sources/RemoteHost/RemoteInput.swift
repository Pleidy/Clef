import AppKit
import ClefRemoteKit

final class RemoteInput {
  let queue = DispatchQueue(label: "clef.input", qos: .userInteractive)
  let source = CGEventSource(stateID: .hidSystemState)
  var heldKeys = Set<String>(), heldButtons = Set<Bool>(), stickyMods = RemoteMods()
  private var momentum: DispatchSourceTimer?
  private var velocity = (0.0, 0.0)
  private var scrolling = false
  var clipboardRevision = -1
  var restoreClipboard: (() -> Void)?
  private let sendEvent: (CGEvent) -> Void
  init(sendEvent: @escaping (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) }) {
    self.sendEvent = sendEvent
  }
  func post(_ event: CGEvent?) {
    guard let event else { return }
    event.setIntegerValueField(.eventSourceUserData, value: 0x434C_524D)
    sendEvent(event)
  }
  func flags() -> CGEventFlags {
    var f = CGEventFlags()
    if stickyMods.contains(.command) { f.insert(.maskCommand) }
    if stickyMods.contains(.control) { f.insert(.maskControl) }
    if stickyMods.contains(.option) { f.insert(.maskAlternate) }
    if stickyMods.contains(.shift) { f.insert(.maskShift) }
    if stickyMods.contains(.fn) { f.insert(.maskSecondaryFn) }
    return f
  }
  func key(_ name: String, _ down: Bool) {
    guard let code = RemoteKeys.codes[name] else { return }
    if let (bit, _) = RemoteMods.keys.first(where: { $0.1 == name }) {
      mods(down ? stickyMods.union(bit) : stickyMods.subtracting(bit))
      return
    }
    if down { heldKeys.insert(name) } else { heldKeys.remove(name) }
    sendKey(code, down)
  }
  private func sendKey(_ code: CGKeyCode, _ down: Bool) {
    let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
    var f = flags()
    if (123...126).contains(code) { f.formUnion([.maskNumericPad, .maskSecondaryFn]) }
    e?.flags = f
    post(e)
  }
  func mods(_ value: RemoteMods) {
    // Release in reverse order before pressing new modifiers. Each event carries the new flags.
    func change(_ bit: RemoteMods, _ name: String, _ down: Bool) {
      guard let code = RemoteKeys.codes[name] else { return }
      if down { stickyMods.insert(bit) } else { stickyMods.remove(bit) }
      let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
      event?.type = .flagsChanged
      event?.flags = flags()
      post(event)
    }
    for (bit, name) in RemoteMods.keys.reversed()
    where stickyMods.contains(bit) && !value.contains(bit) {
      change(bit, name, false)
    }
    for (bit, name) in RemoteMods.keys where !stickyMods.contains(bit) && value.contains(bit) {
      change(bit, name, true)
    }
  }
  func chord(_ c: RemoteChord) {
    guard let code = RemoteKeys.codes[c.key] else { return }
    press(code, with: stickyMods.union(c.mods))
  }
  private func press(_ code: CGKeyCode, with modifiers: RemoteMods) {
    let saved = stickyMods
    mods(modifiers)
    sendKey(code, true)
    sendKey(code, false)
    mods(saved)
  }

  enum Shortcut: Equatable {
    case missionControl
    case key(CGKeyCode, RemoteMods, warn: Bool)

    static func resolve(_ arrow: String, settings: [String: Any]) -> Shortcut? {
      let ids = ["up": "32", "down": "33", "left": "79", "right": "81"]
      guard let id = ids[arrow], let standard = RemoteKeys.codes[arrow] else { return nil }
      let entry = settings[id] as? [String: Any]
      if entry?["enabled"] as? Bool == false {
        if arrow == "up" { return .missionControl }
        return .key(standard, .control, warn: arrow == "left" || arrow == "right")
      }
      guard let value = entry?["value"] as? [String: Any],
        let params = value["parameters"] as? [Int], params.count == 3,
        (0...127).contains(params[1]), params[2] >= 0
      else { return .key(standard, .control, warn: false) }
      let flags = CGEventFlags(rawValue: UInt64(params[2]))
      var mods = RemoteMods()
      if flags.contains(.maskCommand) { mods.insert(.command) }
      if flags.contains(.maskShift) { mods.insert(.shift) }
      if flags.contains(.maskAlternate) { mods.insert(.option) }
      if flags.contains(.maskControl) { mods.insert(.control) }
      if flags.contains(.maskSecondaryFn) { mods.insert(.fn) }
      return .key(CGKeyCode(params[1]), mods, warn: false)
    }
  }

  private func handleChord(_ c: RemoteChord, warnSpaces: () -> Void) {
    guard c.mods == .control, ["left", "right", "up", "down"].contains(c.key) else {
      return queue.async { self.chord(c) }
    }
    let domain = UserDefaults.standard.persistentDomain(forName: "com.apple.symbolichotkeys")
    let settings = domain?["AppleSymbolicHotKeys"] as? [String: Any] ?? [:]
    guard let shortcut = Shortcut.resolve(c.key, settings: settings) else { return }
    queue.async { self.stopMomentum() }
    switch shortcut {
    case .missionControl:
      NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/Mission Control.app"))
    case .key(let code, let modifiers, let warn):
      if warn { warnSpaces() }
      queue.async { self.press(code, with: modifiers) }
    }
  }
  func button(_ right: Bool, _ down: Bool, _ count: Int) {
    if down { heldButtons.insert(right) } else { heldButtons.remove(right) }
    mouse(
      right ? (down ? .rightMouseDown : .rightMouseUp) : (down ? .leftMouseDown : .leftMouseUp),
      location(), right, count)
  }
  func location() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }
  func mouse(_ type: CGEventType, _ point: CGPoint, _ right: Bool, _ count: Int) {
    let e = CGEvent(
      mouseEventSource: source, mouseType: type, mouseCursorPosition: point,
      mouseButton: right ? .right : .left)
    e?.flags = flags()
    e?.setIntegerValueField(.mouseEventClickState, value: Int64(count))
    post(e)
  }
  func pointer(
    _ p: RemotePointer, display: RemoteDisplay, report: @escaping (CGPoint, UInt32) -> Void
  ) {
    queue.async { [self] in
      switch p {
      case .move(let x, let y, let a, let seq):
        let pos = location()

        let dest =
          a
          ? display.point(x, y)
          : CGPoint(x: pos.x + CGFloat(x), y: pos.y + CGFloat(y))
        mouse(
          heldButtons.contains(false)
            ? .leftMouseDragged : heldButtons.contains(true) ? .rightMouseDragged : .mouseMoved,
          dest, heldButtons.contains(true), 1)
        DispatchQueue.main.async { report(dest, seq) }
      case .scroll(let x, let y, let phase): scroll(Double(x), Double(y), Int64(phase))
      }
    }
  }
  func wheel(_ x: Double, _ y: Double, _ phase: Int64, _ inertia: Int64) {
    let e = CGEvent(
      scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(y.rounded()),
      wheel2: Int32(x.rounded()), wheel3: 0)
    e?.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
    e?.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
    e?.setIntegerValueField(.scrollWheelEventMomentumPhase, value: inertia)
    e?.flags = flags()
    post(e)
  }
  func stopMomentum() {
    if let timer = momentum {
      timer.cancel()
      momentum = nil
      wheel(0, 0, 0, 3)
    }
  }
  func scroll(_ x: Double, _ y: Double, _ phase: Int64) {
    stopMomentum()
    if phase != 4 {
      scrolling = true
      velocity = (x, y)
      wheel(x, y, phase, 0)
      return
    }
    guard scrolling else { return }
    scrolling = false
    wheel(0, 0, 4, 0)
    let timer = DispatchSource.makeTimerSource(queue: queue)
    momentum = timer
    timer.schedule(deadline: .now(), repeating: 1.0 / 120)
    var first = true
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let (x, y) = self.velocity
      if max(abs(x), abs(y)) < 0.5 { return self.stopMomentum() }
      self.wheel(x, y, 0, first ? 1 : 2)
      first = false
      self.velocity = (x * 0.94, y * 0.94)
    }
    timer.resume()
  }
  func releaseAll() {
    queue.sync {
      stopMomentum()
      if scrolling {
        wheel(0, 0, 4, 0)
        scrolling = false
      }
      mods([])
      for k in heldKeys { key(k, false) }
      for b in heldButtons { button(b, false, 1) }
    }
    restoreClipboard?()
  }
  func handle(_ message: ToHost, warnSpaces: () -> Void = {}) {
    switch message {
    case .releaseAll: releaseAll()
    case .text(let value, let secure): text(value, secure)
    case .key(let name, let down): queue.async { self.key(name, down) }
    case .mods(let m): queue.async { self.mods(m) }
    case .chord(let c): handleChord(c, warnSpaces: warnSpaces)
    case .button(let right, let down, let count):
      queue.async { self.button(right, down, min(3, max(count, 1))) }
    default: break
    }
  }
}
