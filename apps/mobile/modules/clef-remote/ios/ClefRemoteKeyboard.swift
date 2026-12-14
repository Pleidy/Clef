import ClefRemoteKit
import UIKit

final class ClefRemoteKeyboard: UITextView, UITextViewDelegate {
  override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }
  private let session = ClefRemoteSession.shared
  private var held = [UIKeyboardHIDUsage: String]()
  private let sentinel = "\u{200B}"
  init() {
    super.init(frame: .zero, textContainer: nil)
    text = sentinel
    delegate = self
    autocorrectionType = .no
    autocapitalizationType = .none
    smartQuotesType = .no
    smartDashesType = .no
    backgroundColor = .clear
    tintColor = .clear
    textColor = .clear
  }
  required init?(coder: NSCoder) { return nil }
  func textViewDidChange(_ textView: UITextView) {
    guard markedTextRange == nil else { return }
    let value = text ?? ""
    if value.isEmpty {
      session.send(.chord(value: RemoteChord("backspace")))
    } else {
      let input = value.replacingOccurrences(of: sentinel, with: "")
      if input == "\n" {
        session.send(.chord(value: RemoteChord("enter")))
      } else if !input.isEmpty {
        session.send(.text(value: input, secure: false))
      }
    }
    text = sentinel
    selectedRange = NSRange(location: 1, length: 0)
  }
  override func unmarkText() {
    super.unmarkText()
    textViewDidChange(self)
  }
  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var rest = presses
    for press in presses {
      guard let key = press.key else { continue }
      let special: [UIKeyboardHIDUsage: String] = [
        .keyboardUpArrow: "up", .keyboardDownArrow: "down", .keyboardLeftArrow: "left",
        .keyboardRightArrow: "right", .keyboardEscape: "esc", .keyboardTab: "tab",
        .keyboardReturnOrEnter: "enter", .keyboardDeleteOrBackspace: "backspace",
        .keyboardSpacebar: "space",
      ]
      let name = special[key.keyCode] ?? key.charactersIgnoringModifiers.lowercased()
      guard RemoteKeys.codes[name] != nil, markedTextRange == nil else { continue }
      var mods = RemoteMods()
      if key.modifierFlags.contains(.command) { mods.insert(.command) }
      if key.modifierFlags.contains(.alternate) { mods.insert(.option) }
      if key.modifierFlags.contains(.control) { mods.insert(.control) }
      if key.modifierFlags.contains(.shift) { mods.insert(.shift) }
      if mods.isEmpty && special[key.keyCode] == nil
        && textInputMode?.primaryLanguage?.hasPrefix("zh") == true
      {
        continue
      }
      session.send(.mods(value: mods))
      session.send(.key(name: name, down: true))
      held[key.keyCode] = name
      rest.remove(press)
    }
    if !rest.isEmpty { super.pressesBegan(rest, with: event) }
  }
  override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var rest = presses
    for press in presses {
      if let code = press.key?.keyCode, let name = held.removeValue(forKey: code) {
        session.send(.key(name: name, down: false))
        rest.remove(press)
      }
    }
    if held.isEmpty { session.send(.mods(value: [])) }
    if !rest.isEmpty { super.pressesEnded(rest, with: event) }
  }
  override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    held.removeAll()
    session.send(.releaseAll)
    super.pressesCancelled(presses, with: event)
  }
}
