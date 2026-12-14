import AppKit
import Carbon

final class RemotePrivacy: NSObject {
  private var windows = [NSWindow]()
  private var owner: String?
  var changed: ((Set<CGWindowID>) -> Void)?
  var lock: ((Bool) -> Void)?
  var ids: Set<CGWindowID> { Set(windows.map { CGWindowID($0.windowNumber) }) }
  static var locked: Bool {
    (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool
      == true
  }
  static var sensitive: Bool { locked || IsSecureEventInputEnabled() }
  private(set) var isLocked = locked
  override init() {
    super.init()
    for event in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
      DistributedNotificationCenter.default().addObserver(
        self, selector: #selector(state(_:)), name: NSNotification.Name(event), object: nil)
    }
    NotificationCenter.default.addObserver(
      self, selector: #selector(displays),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
  }
  @objc private func state(_ event: Notification) {
    isLocked = event.name.rawValue == "com.apple.screenIsLocked"
    lock?(isLocked)
  }
  func poll() {
    let current = Self.locked
    if isLocked != current {
      isLocked = current
      lock?(current)
    }
  }
  @objc private func displays() { if let owner { show(owner) } }
  func show(_ name: String?) {
    owner = name
    for w in windows {
      w.orderOut(nil)
      w.close()
    }
    windows = []
    if let name {
      for screen in NSScreen.screens {
        let w = NSWindow(
          contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.backgroundColor = .black
        w.isOpaque = true
        w.ignoresMouseEvents = true
        w.level = .screenSaver
        w.sharingType = .none
        w.hasShadow = false
        w.collectionBehavior = [
          .canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle,
        ]
        let label = NSTextField(labelWithString: "正在被 \(String(name.prefix(64))) 远程控制")
        label.textColor = .white
        label.font = .systemFont(ofSize: 22, weight: .medium)
        label.alignment = .center
        label.frame = NSRect(
          x: 0, y: screen.frame.height / 2 - 20, width: screen.frame.width, height: 40)
        w.contentView?.addSubview(label)
        w.setFrame(screen.frame, display: true)
        w.orderFrontRegardless()
        windows.append(w)
      }
    }
    changed?(ids)
  }
}
