import AppKit
import Speech

enum RemoteTCC {
  static func check(capture: Bool? = nil) {
    emit(
      "permissions",
      [
        "screen": capture ?? CGPreflightScreenCaptureAccess(),
        "accessibility": AXIsProcessTrusted(),
        "speech": SFSpeechRecognizer.authorizationStatus() == .authorized,
      ])
  }
  static func request(_ name: String) {
    guard
      let pane = [
        "screen": "ScreenCapture", "accessibility": "Accessibility", "speech": "SpeechRecognition",
      ][name],
      let url = URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_" + pane)
    else { return }
    if name == "speech", SFSpeechRecognizer.authorizationStatus() == .notDetermined {
      SFSpeechRecognizer.requestAuthorization { _ in DispatchQueue.main.async { check() } }
      return
    }
    if name == "screen" { CGRequestScreenCaptureAccess() }
    if name == "accessibility" {
      _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    }
    NSWorkspace.shared.open(url)
    check()
  }
}
