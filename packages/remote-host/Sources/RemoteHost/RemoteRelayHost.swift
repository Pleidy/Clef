import ClefRemoteKit
import Foundation

final class RelayHost {
  let device: Device, config: RelayConfig
  private let pipe: ControlPipe
  private var socket: RemoteRelay?
  private var retry = RemoteReconnect()
  private var stopped = false
  private let accept: (RemoteLink, Device) -> Void
  init(
    _ device: Device, _ config: RelayConfig, _ pipe: ControlPipe, delay: Double,
    accept: @escaping (RemoteLink, Device) -> Void
  ) {
    self.device = device
    self.config = config
    self.pipe = pipe
    self.accept = accept
    schedule(delay)
  }
  private func schedule(_ delay: Double) {
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in self?.open() }
  }
  private func open() {
    guard !stopped else { return }
    let id = device.deviceId
    guard
      let s = RemoteRelay(
        config: config, auth: device.authKeyBase64, computer: true,
        sign: { [weak self] deployment, nonce, reply in
          self?.pipe.sign(deviceId: id, deploymentId: deployment, nonce: nonce) {
            [weak self] room, proof in
            guard let room, room == self?.config.roomId, let proof else { return reply(nil) }
            reply([
              "type": "auth", "role": "computer", "deviceId": id, "roomId": room,
              "deploymentId": deployment, "proof": proof,
            ])
          }
        })
    else { return }
    socket = s
    s.onReady = { [weak self] n in
      guard let self else { return }
      if n >= self.device.generation { return self.stop() }
      self.retry.connected()
    }
    s.onPeer = { [weak self] link in
      guard let self, !self.stopped else { return }
      self.accept(link, self.device)
    }
    s.onClose = { [weak self] code in
      guard let self, !self.stopped else { return }
      self.socket = nil
      if code != 4002 { self.schedule(self.retry.retry()) }
    }
    s.start()
  }
  func stop() {
    stopped = true
    socket?.close()
    socket = nil
  }
}
