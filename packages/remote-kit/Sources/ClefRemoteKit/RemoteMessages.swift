import Foundation

public enum RemoteFeature: String, CaseIterable {
  case pointer, keyboard, udp, cursor, screen, repair, fec, crop, ltr, audio, files, clipboard,
    speech, privacy
  public static let input: [RemoteFeature] = [
    .pointer, .keyboard, .udp, .cursor, .screen, .repair, .fec, .crop, .ltr, .audio, .files,
    .clipboard, .speech, .privacy,
  ]
  public static func negotiate(_ names: [String], local: [RemoteFeature] = input) -> [String] {
    local.map(\.rawValue).filter(names.contains)
  }
}
public protocol RemoteMessage: Codable {
  static var known: Set<String> { get }
  static var unknown: Self { get }
}
extension RemoteMessage {
  public func encoded() throws -> Data { try Data([0]) + JSONEncoder().encode(self) }
  public static func decode(_ payload: Data) throws -> Self {
    guard payload.first == 0 else { throw RemoteError.invalid }
    let json = payload.dropFirst()
    guard let map = try JSONSerialization.jsonObject(with: json) as? [String: Any], map.count == 1,
      let key = map.keys.first
    else { throw RemoteError.invalid }
    if !known.contains(key) { return unknown }
    return try JSONDecoder().decode(Self.self, from: json)
  }
}
public enum ToHost: RemoteMessage {
  case hello(features: [String])
  case ping, pong, releaseAll
  case key(name: String, down: Bool)
  case mods(value: RemoteMods)
  case chord(value: RemoteChord)
  case text(value: String, secure: Bool)
  case button(right: Bool, down: Bool, count: Int)
  case screen(request: ScreenRequest?)
  case screenCrop(rect: CGRect, cropId: UInt32)
  case showDisplay(id: UInt32?)
  case requestKeyframe
  case videoStatus(stage: String, fps: Int)
  case screenReport(loss: Double, rttMs: Double, rxBps: Int)
  case screenPace(idle: Bool)
  case pointerTo(x: Float, y: Float, seq: UInt32)
  case unlock(password: String)
  case privacyScreen(on: Bool)
  case unlockWake
  case dictation(on: Bool)
  case clipboardGet
  case clipboard(value: RemoteClipboard)
  case transfer(message: FileControl)
  case unknown
  public static let known: Set<String> = [
    "hello", "ping", "pong", "releaseAll", "key", "mods", "chord", "text", "button", "screen",
    "screenCrop", "showDisplay", "requestKeyframe", "videoStatus", "screenReport", "screenPace",
    "pointerTo",
    "privacyScreen", "unlockWake", "unlock", "dictation", "clipboardGet", "clipboard", "transfer",
  ]
}
public enum ToPhone: RemoteMessage {
  case hello(features: [String], udpPort: UInt16, session: UInt32, control: Bool)
  case permissions(control: Bool)
  case displays(items: [RemoteDisplay], selected: UInt32, pinned: UInt32?)
  case screenView(
    width: Int, height: Int, codec: String, display: UInt32, features: [String], crop: ScreenCrop,
    firstFrame: UInt32)
  case notice(text: String)
  case cursorShape(kind: String)
  case screenTail(frameId: UInt32)
  case screenFailed(reason: String)
  case ping, pong, udpOK, replaced, unknown
  case clipboard(value: RemoteClipboard)
  case clipboardNone
  case transfer(message: FileControl)
  case privacyScreen(on: Bool)
  case lockState(locked: Bool)
  case dictation(phase: String)
  case live(committed: String, pending: String)
  case level(rms: Float)
  case typed(text: String)
  public static let known: Set<String> = [
    "hello", "permissions", "ping", "pong", "udpOK", "replaced", "displays", "screenView",
    "clipboard", "clipboardNone", "transfer", "privacyScreen", "lockState", "dictation", "live",
    "level", "typed", "notice", "cursorShape", "screenTail", "screenFailed",
  ]
}
