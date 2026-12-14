import AppKit
import Carbon
import ClefRemoteKit

extension RemoteInput {
  func text(_ string: String, _ secure: Bool) {
    guard !string.isEmpty, string.utf8.count <= 65536 else { return }
    if !secure, string.count == 1, RemoteKeys.codes[string.lowercased()] != nil,
      queue.sync(execute: { !stickyMods.isEmpty })
    {
      queue.async { self.chord(RemoteChord(string.lowercased())) }
      return
    }
    let locked =
      (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool
      == true
    if !secure && !locked && !IsSecureEventInputEnabled()
      && (string.utf16.count > 64 || !string.utf8.allSatisfy({ $0 < 128 }))
    {
      queue.sync {}
      restoreClipboard?()
      let pb = NSPasteboard.general
      let saved = (pb.pasteboardItems ?? []).map { item in
        let copy = NSPasteboardItem()
        for type in item.types {
          if let data = item.data(forType: type) { copy.setData(data, forType: type) }
        }
        return copy
      }
      pb.clearContents()
      pb.setString(string, forType: .string)
      let revision = pb.changeCount
      let restore = { [weak self] in
        guard self?.clipboardRevision == revision else { return }
        self?.restoreClipboard = nil
        if pb.changeCount == revision {
          pb.clearContents()
          pb.writeObjects(saved)

        }
      }
      clipboardRevision = revision
      restoreClipboard = restore
      queue.async { self.chord(RemoteChord("v", .command)) }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: restore)
      return
    }
    queue.async { [self] in
      let units = Array(string.utf16)
      var i = 0
      while i < units.count {
        var end = min(units.count, i + 20)
        if end < units.count && (0xd800...0xdbff).contains(units[end - 1]) { end -= 1 }
        for down in [true, false] {
          let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
          e?.flags = []
          e?.keyboardSetUnicodeString(stringLength: end - i, unicodeString: Array(units[i..<end]))
          post(e)
        }
        i = end
      }
    }
  }
}
