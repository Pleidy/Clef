import Foundation

public struct RemoteMods: OptionSet, Codable {
  public let rawValue: UInt8
  public init(rawValue: UInt8) { self.rawValue = rawValue }
  public static let command = Self(rawValue: 1), shift = Self(rawValue: 2),
    option = Self(rawValue: 4), control = Self(rawValue: 8), fn = Self(rawValue: 16)
  public static let keys: [(RemoteMods, String)] = [
    (.command, "cmd"), (.shift, "shift"), (.option, "alt"), (.control, "ctrl"), (.fn, "fn"),
  ]
}
public enum RemoteKeys {
  public static let codes: [String: UInt16] = {
    let names =
      "a s d f h g z x c v § b q w e r y t 1 2 3 4 6 5 = 9 7 - 8 0 ] o u [ i p enter l j ' k ; \\ , / n m . tab space ` backspace"
      .split(separator: " ")
    var map = Dictionary(uniqueKeysWithValues: names.enumerated().map { (String($1), UInt16($0)) })
    map.merge([
      "esc": 53, "cmd": 55, "shift": 56, "caps": 57, "alt": 58, "ctrl": 59, "fn": 63, "home": 115,
      "end": 119, "pageup": 116, "pagedown": 121, "delete": 117, "left": 123, "right": 124,
      "down": 125, "up": 126,
    ]) { a, _ in a }
    for (i, v) in [
      122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90,
    ].enumerated() { map["f\(i+1)"] = UInt16(v) }
    return map
  }()
}
public struct RemoteChord: Codable, Equatable {
  public let key: String, mods: RemoteMods
  public init(_ key: String, _ mods: RemoteMods = []) {
    self.key = key
    self.mods = mods
  }
}
public enum RemoteStep: Codable {
  case chord(RemoteChord)
  case text(String)
  case delay(milliseconds: UInt32)
}
