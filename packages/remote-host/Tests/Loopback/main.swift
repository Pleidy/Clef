import AVFoundation
import ClefRemoteKit
import Foundation
import Network

// Isolated helper, ephemeral credentials, no input events or pixel dumps.
let args = CommandLine.arguments
let blocked = args.contains("drop")
let useUDP = args.contains("udp") || blocked || args.contains("bonjour")
let codec = args.contains("h264") ? "h264" : "hevc"
let key = Data((0..<32).map { _ in UInt8.random(in: 0...255) })
let host = UUID().uuidString
let device = UUID().uuidString
let helper = Process()
let input = Pipe()
let output = Pipe()
helper.executableURL = URL(fileURLWithPath: args[1])
helper.environment = ProcessInfo.processInfo.environment.merging([
  "CLEF_REMOTE_VIDEO_DIAGNOSTICS": "1"
]) { _, new in new }
helper.standardInput = input
helper.standardOutput = output
try helper.run()
func command(_ m: [String: Any]) {
  input.fileHandleForWriting.write(try! JSONSerialization.data(withJSONObject: m) + Data([10]))
}
func finish(_ code: Int32) -> Never {
  input.fileHandleForWriting.closeFile()
  let deadline = Date().addingTimeInterval(3)
  while helper.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.01) }
  if helper.isRunning {
    helper.terminate()
    exit(13)
  }
  exit(code)
}
let crypto = try RemoteCrypto()
let offer = crypto.offer(host: host, id: device)
var tcp: NWConnection!
var udp: NWConnection?
var channel: RemoteChannel!
var session: UInt32 = 0
// Exercise the actual phone state machine, including its first-frame recovery timer.
final class Link: VideoTransport {
  let cellular = false, relayed = false, screenFPS = 60
  func send(_ message: ToHost) {
    if case .screen(let request) = message, request != nil {
      sendMessage(.screen(request: ScreenRequest(codecs: [codec], route: .lan, fps: 60)))
    } else {
      if case .requestKeyframe = message { print("phone requested keyframe") }
      sendMessage(message)
    }
  }
  func feedback(_ f: VideoFeedback) { tcp.writeFrame(try! channel.seal(f.data), established: true) }
}
final class Surface: VideoSurface {
  var size = CGSize.zero
  var expected = CGSize.zero
  var cursorShape = ""
  func cursor(_ p: CGPoint, shape: String) { cursorShape = shape }
  func geometry(_ value: CGSize) { size = value }
  func clear() { layer.sampleBufferRenderer.flush() }
  func present(_ sample: CMSampleBuffer, rect: CGRect) {
    guard let image = sample.imageBuffer, size.width > 0, size.height > 0, !rect.isEmpty,
      CVPixelBufferGetWidth(image) == Int(expected.width),
      CVPixelBufferGetHeight(image) == Int(expected.height)
    else { finish(5) }
    let attachments =
      CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[String: Any]]
    guard attachments?.first?[kCMSampleAttachmentKey_DisplayImmediately as String] as? Bool == true
    else { finish(8) }
    if layer.sampleBufferRenderer.isReadyForMoreMediaData {
      layer.sampleBufferRenderer.enqueue(sample)
      video.enqueued()
      decoded += 1
    }
    if decoded == 3 {
      Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { _ in checkDisplay() }
    }
  }
}
let transport = Link()
let surface = Surface()
let video = PhoneVideo(transport)
video.attach(surface)
video.notify = { event in
  if let reason = event["error"] as? String, !reason.isEmpty {
    print("phone error", reason)
    finish(4)
  }
}
var negotiated = [String]()
var rx: VideoReceiver?
var early = [VideoPiece]()
var pieces = 0
var decoded = 0
var received = 0
let layer = AVSampleBufferDisplayLayer()
layer.frame = CGRect(x: 0, y: 0, width: 640, height: 400)
var udpFrames = 0
var tcpFrames = 0
func checkDisplay() {
  guard layer.sampleBufferRenderer.status != .failed else {
    print("layer failed", (layer.sampleBufferRenderer.error as NSError?)?.code ?? 0)
    finish(10)
  }
  if #available(macOS 14.4, *) {
    guard layer.isReadyForDisplay else { return }
  } else if layer.sampleBufferRenderer.status != .rendering {
    return
  }
  video.displayed()
  print(
    "decoded", decoded, "reassembled", received, "display ready, TCP pieces", tcpFrames,
    "UDP pieces", udpFrames)
  if useUDP && !blocked && udpFrames == 0 { finish(11) }
  if blocked && tcpFrames == 0 { finish(12) }
  finish(0)
}
func sendMessage(_ m: ToHost) { tcp.writeFrame(try! channel.seal(m.encoded()), established: true) }
func consume(_ data: Data, via: String) throws {
  video.piece(data, via: via)
  let p = try VideoPiece(data: Data(data.dropFirst()))
  pieces += 1
  if let rx {
    rx.ingest(p, now: ProcessInfo.processInfo.systemUptime * 1000)
  } else {
    early.append(p)
  }
}
func listen() {
  udp?.receiveMessage { data, _, _, _ in
    if let data, let frame = try? channel.unpack(data, session: session), frame.first == 3, !blocked
    {
      udpFrames += 1
      try? consume(frame, via: "UDP")
    }
    listen()
  }
}
func request() { video.connected(RemoteLink(tcp), features: negotiated) }
func read() {
  tcp.readFrame(established: true) { data in
    do {
      guard let data else {
        print("closed")
        finish(2)
      }
      let f = try channel.open(data)
      if f.first == 3 {
        tcpFrames += 1
        try consume(f, via: "TCP")
      } else if f.first == 0 {
        let message = try ToPhone.decode(f)
        switch message {
        case .hello(let features, let port, let sid, _):
          print("hello", features.contains("screen"), "UDP port", port)
          negotiated = features
          session = sid
          if useUDP, case .hostPort(let addr, _) = tcp.currentPath?.remoteEndpoint {
            udp = NWConnection(host: addr, port: NWEndpoint.Port(rawValue: port)!, using: .udp)
            udp!.start(queue: .main)
            udp!.send(
              content: try channel.datagram(Data([4]), session: sid), completion: .idempotent)
            listen()
          } else {
            request()
          }
        case .udpOK:
          print("udpOK")
          request()
        case .ping: sendMessage(.pong)
        case .displays(let list, let id, _):
          print("displays", list.count, "selected", id)
          if !blocked {
            video.handle(message)
          } else {
            print("withholding topology to test first screenView")
          }
        case .screenFailed(let reason):
          print("failed", reason)
          finish(3)
        case .screenView(let w, let h, let c, let d, let features, _, let base):
          print("screenView", w, h, c, d, features)
          rx = VideoReceiver(first: base)
          for p in early { rx!.ingest(p, now: ProcessInfo.processInfo.systemUptime * 1000) }
          early = []
          surface.expected = CGSize(width: w, height: h)
          video.handle(message)
        default: video.handle(message)
        }
      }
      read()
    } catch {
      print("protocol failure", error)
      finish(6)
    }
  }
}
var browser: NWBrowser?
func discover(_ port: UInt16) {
  if !args.contains("bonjour") {
    return connect(
      .hostPort(host: NWEndpoint.Host(args[2]), port: NWEndpoint.Port(rawValue: port)!))
  }
  let b = NWBrowser(for: .bonjourWithTXTRecord(type: "_clef-remote._tcp", domain: nil), using: .tcp)
  browser = b
  b.browseResultsChangedHandler = { results, _ in
    for result in results where tcp == nil {
      guard case .bonjour(let txt) = result.metadata, txt["id"] == host else { continue }
      print("Bonjour TXT matched")
      connect(result.endpoint)
    }
  }
  b.start(queue: .main)
}
func connect(_ endpoint: NWEndpoint) {
  tcp = NWConnection(to: endpoint, using: .tcp)
  tcp.start(queue: .main)
  tcp.writeFrame(try! JSONEncoder().encode(offer), established: false)
  tcp.readFrame(established: false) { data in
    guard let data, let a = try? JSONDecoder().decode(Answer.self, from: data),
      let ch = try? crypto.finish(offer, a, auth: key)
    else { finish(1) }
    channel = ch
    sendMessage(.hello(features: RemoteFeature.input.map(\.rawValue)))
    read()
    Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { _ in
      sendMessage(.ping)
      if decoded > 0 && decoded < 3 { sendMessage(.requestKeyframe) }
    }
    Timer.scheduledTimer(withTimeInterval: 0.005, repeats: true) { _ in
      guard let rx else { return }
      for frame in rx.poll(
        now: ProcessInfo.processInfo.systemUptime * 1000, rtt: 8,
        feedback: { _ in })
      {
        received += 1
        if frame.header.keyframe {
          var params = VideoParameters()
          let payload = try! params.extract(frame.bytes, hevc: codec == "hevc")
          print("parameter sets", params.sets.count, "NAL bytes", payload.count)
        }

      }
    }
  }
}
var buffer = Data()
output.fileHandleForReading.readabilityHandler = { handle in
  let data = handle.availableData
  DispatchQueue.main.async {
    if data.isEmpty { exit(9) }
    buffer.append(data)
    while let end = buffer.firstIndex(of: 10) {
      let line = Data(buffer[..<end])
      buffer.removeSubrange(...end)
      guard let msg = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else {
        continue
      }
      if let port = msg["port"] as? UInt16, tcp == nil && browser == nil { discover(port) }
      if let sampled = msg["sampled"], let empty = msg["emptyDirty"], let ll = msg["lowLatency"],
        let ltr = msg["ltr"], let qp = msg["qpStatus"]
      {
        print(
          "complete samples", sampled, "empty dirtyRects", empty, "low latency", ll, "LTR", ltr,
          "QP status", qp)
      }
      if let screen = msg["screen"] { print("preflight", screen) }
    }
  }
}
command([
  "type": "configure", "host": host, "enabled": true, "port": 0,
  "devices": [["deviceId": device, "authKeyBase64": key.base64EncodedString(), "generation": 1]],
])
command(["type": "checkPermissions"])
DispatchQueue.main.asyncAfter(deadline: .now() + 12) {
  print("timed out", pieces, received, decoded)
  finish(7)
}
RunLoop.main.run()
