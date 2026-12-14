import AppKit
import ClefRemoteKit

final class RemoteDisplays {
  private(set) var topology = DisplayTopology()
  var changed: (() -> Void)?
  var current: RemoteDisplay? { topology.selected }
  private static let callback: CGDisplayReconfigurationCallBack = { _, flags, context in
    guard flags.rawValue & 1 == 0, let context else { return }
    let owner = Unmanaged<RemoteDisplays>.fromOpaque(context).takeUnretainedValue()
    DispatchQueue.main.async { owner.reload() }
  }
  init() {
    reload()
    CGDisplayRegisterReconfigurationCallback(
      Self.callback, Unmanaged.passUnretained(self).toOpaque())
  }
  deinit {
    CGDisplayRemoveReconfigurationCallback(Self.callback, Unmanaged.passUnretained(self).toOpaque())
  }
  func reload() {
    var screens = [CGDirectDisplayID: NSScreen]()
    for screen in NSScreen.screens {
      if let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber {
        screens[id.uint32Value] = screen
      }
    }
    var ids = [CGDirectDisplayID](repeating: 0, count: 64)
    var count: UInt32 = 0
    let ok = CGGetActiveDisplayList(UInt32(ids.count), &ids, &count) == .success
    let active = Set(ids.prefix(ok ? Int(count) : 0)).union(screens.keys)
    let list = active.sorted().compactMap { id -> RemoteDisplay? in
      let frame = CGDisplayBounds(id)
      guard CGDisplayIsActive(id) != 0, CGDisplayMirrorsDisplay(id) == kCGNullDirectDisplay,
        !frame.isEmpty
      else { return nil }
      let pixels = CGDisplayCopyDisplayMode(id)?.pixelWidth ?? CGDisplayPixelsWide(id)
      return RemoteDisplay(
        id: id, name: screens[id]?.localizedName ?? "显示器 \(id)", frame: frame,
        scale: Double(screens[id]?.backingScaleFactor ?? max(1, CGFloat(pixels) / frame.width)),
        isMain: id == CGMainDisplayID())
    }
    if list != topology.screens {
      topology.replace(list)
      changed?()
    }
  }
  func pin(_ id: UInt32?) {
    topology.pin(id)
    changed?()
  }
  func follow(_ p: CGPoint) {
    if topology.follow(p, now: ProcessInfo.processInfo.systemUptime) { changed?() }
  }
  var message: ToPhone {
    .displays(items: topology.screens, selected: current?.id ?? 0, pinned: topology.pinned)
  }
  private var shape = ""
  func cursorShape(reset: Bool = false) -> String? {
    let cursor = NSCursor.currentSystem
    let choices: [(NSCursor, String)] = [
      (.iBeam, "text"), (.pointingHand, "hand"), (.crosshair, "crosshair"), (.openHand, "openHand"),
      (.closedHand, "closedHand"), (.resizeLeftRight, "resizeX"), (.resizeUpDown, "resizeY"),
    ]
    let next = choices.first { $0.0 == cursor }?.1 ?? "arrow"
    guard reset || next != shape else { return nil }
    shape = next
    return next
  }
}
