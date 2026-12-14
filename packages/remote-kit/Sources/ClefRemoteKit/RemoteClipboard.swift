import Foundation

// Large clipboard items always follow the binary transfer path.
public enum RemoteClipboard: Codable, Equatable {
  case text(String)
  case image(UInt32)
  case file(UInt32)
  public static let maxText = 64 * 1024, maxImage = 20 * 1024 * 1024
  public var textValue: String? {
    guard case .text(let value) = self, value.utf8.count <= Self.maxText else { return nil }
    return value
  }
}
