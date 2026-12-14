import ClefRemoteKit
import Foundation

struct Device: Decodable, Equatable {
  let deviceId: String, authKeyBase64: Data, generation: Int, name: String?
}
struct Command: Decodable {
  let relay: RelayConfig?, paths: [String]?, deviceId: String?
  let stayAwake: Bool?, qualityPreset: String?
  let type: String, enabled: Bool?, host: String?, port: UInt16?, devices: [Device]?,
    permission: String?, requestId: String?, proof: String?, roomId: String?
}
func emit(_ type: String, _ fields: [String: Any] = [:]) {
  var body = fields
  body["type"] = type
  if let data = try? JSONSerialization.data(withJSONObject: body) {
    FileHandle.standardOutput.write(data + Data([10]))
  }
}
final class ControlPipe {
  private var requests = [String: (String?, String?) -> Void]()
  func sign(
    deviceId: String, deploymentId: String, nonce: String,
    reply: @escaping (String?, String?) -> Void
  ) {
    let id = UUID().uuidString
    requests[id] = reply
    emit(
      "relayAuthRequest",
      ["requestId": id, "deviceId": deviceId, "deploymentId": deploymentId, "nonce": nonce])
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
      self.requests.removeValue(forKey: id)?(nil, nil)
    }
  }
  func start(_ server: RemoteServer) {
    Thread.detachNewThread {
      while let line = readLine() {
        guard let c = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) else {
          continue
        }
        DispatchQueue.main.async {
          switch c.type {
          case "configure": server.configure(c)
          case "setDevices": server.setDevices(c.devices ?? [])
          case "sendFiles":
            if let id = c.deviceId, let paths = c.paths { server.sendFiles(id, paths) }
          case "disconnect": server.disconnect(replaced: true)
          case "checkPermissions": RemoteTCC.check()
          case "requestPermissions": RemoteTCC.request(c.permission ?? "")
          case "relayAuthReply":
            if let id = c.requestId { self.requests.removeValue(forKey: id)?(c.roomId, c.proof) }
          case "shutdown": server.quit()
          default: break
          }
        }
      }
      DispatchQueue.main.async { server.quit() }
    }
  }
}
