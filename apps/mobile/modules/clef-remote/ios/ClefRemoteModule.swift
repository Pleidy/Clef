import ClefRemoteKit
import ExpoModulesCore
import UIKit

public final class ClefRemoteModule: Module {
  private var chat: ChatDictation?
  private var remoteOpen = false

  public func definition() -> ModuleDefinition {
    Name("ClefRemote")
    Events("status", "video", "activity", "chatSpeech", "chatLevel")
    AsyncFunction("startChatDictation") { (id: String) in
      guard !self.remoteOpen else { return false }
      self.chat?.cancel()
      let run = ChatDictation(id: id) { [weak self] event, fields in
        self?.sendEvent(event, fields)
      }
      self.chat = run
      run.start()
      return true
    }.runOnQueue(.main)
    AsyncFunction("endChatDictation") { (id: String, commit: Bool) in
      guard let run = self.chat, run.id == id else { return }
      if commit { run.finish() } else { run.cancel() }
    }.runOnQueue(.main)
    OnAppEntersBackground {
      DispatchQueue.main.async { [weak self] in self?.chat?.interrupt() }
    }
    AsyncFunction("transfer") { (action: String, id: Int) in
      ClefRemoteSession.shared.files.perform(action, UInt32(clamping: id))
    }.runOnQueue(.main)
    AsyncFunction("privacy") { (on: Bool) in ClefRemoteSession.shared.send(.privacyScreen(on: on)) }
      .runOnQueue(.main)
    AsyncFunction("unlock") { ClefRemoteSession.shared.unlock() }.runOnQueue(.main)
    AsyncFunction("dictation") { (on: Bool) in
      let audio = ClefRemoteSession.shared.audio
      if on { audio.start() } else { audio.stop() }
    }.runOnQueue(.main)
    AsyncFunction("screen") { (enabled: Bool, quality: String) in
      ClefRemoteSession.shared.video.options(enabled, quality)
    }.runOnQueue(.main)
    AsyncFunction("display") { (id: Int) in
      ClefRemoteSession.shared.send(.showDisplay(id: id == 0 ? nil : UInt32(exactly: id)))
    }.runOnQueue(.main)
    AsyncFunction("connect") {
      (host: String, device: String, secret: String, port: Int, addresses: [String], relay: String)
      in
      self.chat?.interrupt()
      self.remoteOpen = true
      let session = ClefRemoteSession.shared
      session.event = { [weak self] in self?.sendEvent("activity", $0) }
      session.video.notify = { [weak self] fields in self?.sendEvent("video", fields) }
      session.notify = { [weak self] value in self?.sendEvent("status", ["state": value]) }
      session.connect(host, device, secret, port, addresses, relay)
    }.runOnQueue(.main)
    AsyncFunction("disconnect") {
      self.remoteOpen = false
      ClefRemoteSession.shared.disconnect()
    }.runOnQueue(.main)
    AsyncFunction("paste") {
      let session = ClefRemoteSession.shared
      guard session.control, !session.locked, let value = UIPasteboard.general.string,
        !value.isEmpty,
        value.utf8.count <= 65536
      else { return false }
      session.send(.text(value: value, secure: false))
      return true
    }.runOnQueue(.main)
    AsyncFunction("chord") { (key: String, mods: Int) in
      ClefRemoteSession.shared.send(
        .chord(value: RemoteChord(key, RemoteMods(rawValue: UInt8(clamping: mods)))))
    }.runOnQueue(.main)
    AsyncFunction("mods") { (mods: Int) in
      ClefRemoteSession.shared.send(.mods(value: RemoteMods(rawValue: UInt8(clamping: mods))))
    }.runOnQueue(.main)
    OnDestroy {
      DispatchQueue.main.async {
        self.chat?.cancel()
        ClefRemoteSession.shared.disconnect()
      }
    }
    View(ClefRemoteView.self) {
      Prop("trackpad") { (view: ClefRemoteView, trackpad: Bool) in view.trackpad = trackpad }
      Prop("keyboard") { (view: ClefRemoteView, visible: Bool) in
        DispatchQueue.main.async {
          if visible {
            view.keyboard.becomeFirstResponder()
          } else if view.keyboard.isFirstResponder {
            view.keyboard.resignFirstResponder()
            view.reset()
          }
        }
      }
    }
  }
}

final class ClefRemoteGlass: ExpoView {
  required init(appContext: AppContext?) {
    super.init(appContext: appContext)
    let effect = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
    effect.frame = bounds
    effect.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(effect)
    isUserInteractionEnabled = false
  }
}
public final class ClefRemoteGlassModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClefRemoteGlass")
    View(ClefRemoteGlass.self) {}
  }
}
