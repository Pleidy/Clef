import AVFoundation
import ClefRemoteKit
import Network
import OSLog
import VideoToolbox

protocol VideoTransport: AnyObject {
  var relayed: Bool { get }
  var cellular: Bool { get }
  var screenFPS: Int { get }
  func send(_ m: ToHost)
  func feedback(_ f: VideoFeedback)
}
protocol VideoSurface: AnyObject {
  func geometry(_ size: CGSize)
  func present(_ sample: CMSampleBuffer, rect: CGRect)
  func cursor(_ p: CGPoint, shape: String)
  func clear()
}

final class PhoneVideo {
  unowned let session: VideoTransport
  weak var view: VideoSurface?
  var notify: (([String: Any]) -> Void)?
  private var decoder: ClefRemoteDecoder?
  private var receiver = VideoReceiver()
  private var epoch: UInt32?
  private var early = [VideoPiece]()
  private var crops = [UInt32: CGRect]()
  private var ack = VideoACK()
  private var clock: Timer?
  private(set) var active = false
  private var wanted = true, available = false, idle = false
  private var route: RemoteRoute = .lan
  private var quality: String?
  private var reason = "", shape = "arrow"
  private var displays = [RemoteDisplay]()
  private var selected: UInt32 = 0, pinned: UInt32?
  private var lastPing = 0.0, rtt = 12.0, lastInput = 0.0, lastReport = 0.0, lastACK = 0.0
  private var frameCount = 0, bytes = 0, previousReceived = 0, previousMissing = 0,
    previousRecovered = 0, previousLost = 0
  private var fps = 0
  private var cursorPoint = CGPoint.zero
  private var now: Double { ProcessInfo.processInfo.systemUptime }
  private var lastPresented: UInt32?
  private var pendingPicture: (VideoPiece, CMSampleBuffer)?
  private var lastPicture: CMSampleBuffer?
  private var lastRect = ScreenCrop.full
  private var arrivals = [UInt32: Double]()
  private var latency = [Double]()
  private var started = 0.0, requests = 0
  private var fallback = CGSize.zero, codec = "", h264Only = false, visible = false
  private var stage = "waiting", lastStage = ""
  private var retries = 0, lastEnqueue = 0.0
  private var lostAtEnqueue = 0
  private let log = Logger(subsystem: "com.clef.app", category: "remote.video")
  private var streamDisplay: UInt32?
  // Without matching topology, keep the full stream until we know cropping adds detail.
  var canCrop: Bool {
    guard active, streamDisplay == selected,
      let display = displays.first(where: { $0.id == selected })
    else { return false }
    return fallback.width < (display.frame.width * display.scale).rounded(.down) - 2
  }
  var displaySize: CGSize { displays.first { $0.id == selected }?.frame.size ?? fallback }
  init(_ owner: VideoTransport) { session = owner }
  func attach(_ next: VideoSurface) {
    view = next
    next.geometry(displaySize)
    if let lastPicture { next.present(lastPicture, rect: lastRect) }
    if active { next.cursor(cursorPoint, shape: shape) }
  }
  func connected(_ c: RemoteLink, features: [String]) {
    available = features.contains("screen")
    route = .lan
    if session.cellular || c.direct?.currentPath?.usesInterfaceType(.cellular) == true {
      route = .cellular
    } else if c.relayed {
      route = .wifi
    } else if case .hostPort(let host, _) = c.direct?.currentPath?.remoteEndpoint {
      switch host {
      case .ipv4(let address): if address.rawValue.first == 100 { route = .wifi }
      case .ipv6(let address):
        if address.rawValue.starts(with: [0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0]) { route = .wifi }
      default: break
      }
    }
    start()
  }
  func start() {
    guard wanted else { return publish() }
    guard available else {
      reason = "unsupported"
      publish()
      return
    }
    stage = "waiting"
    reason = ""
    active = true
    lastInput = now
    lastReport = now
    idle = false
    started = now
    requests = 0
    requestScreen()
    clock?.invalidate()
    let timer = Timer(timeInterval: 0.01, repeats: true) { [weak self] _ in self?.drain() }
    RunLoop.main.add(timer, forMode: .common)
    clock = timer
    publish()
  }
  private func requestScreen() {
    session.send(
      .screen(
        request: ScreenRequest(
          codecs: !h264Only && VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC)
            ? ["hevc", "h264"] : ["h264"], quality: quality, route: route,
          fps: session.screenFPS)))
  }
  func suspend() {
    session.send(.screen(request: nil))
    clear()
  }
  private func clear() {
    clock?.invalidate()
    clock = nil
    reason = ""
    stage = "off"
    visible = false
    codec = ""
    transport = ""
    retries = 0
    decoder = nil
    epoch = nil
    streamDisplay = nil
    active = false
    idle = false
    pendingPicture = nil
    ack = VideoACK()
    fps = 0
    bytes = 0
    frameCount = 0
    previousLost = 0
    previousMissing = 0
    previousReceived = 0
    previousRecovered = 0
    lastPresented = nil
    lastPicture = nil
    early = []
    arrivals = [:]
    crops = [:]
    latency = []
    receiver = VideoReceiver()
    view?.clear()
  }
  func reset(resetOptions: Bool = true) {
    clear()
    if resetOptions {
      quality = nil
      wanted = true
    }
    available = false
    fallback = .zero
    h264Only = false
    selected = 0
    displays = []
    pinned = nil
    fps = 0
    lastPing = 0
    reason = ""
    frameCount = 0
    bytes = 0
  }
  func options(_ on: Bool, _ preset: String) {
    wanted = on
    quality = preset == "default" ? nil : preset
    if on {
      clear()
      start()
    } else {
      suspend()
      publish()
    }
  }
  func activity() {
    guard active else { return }
    lastInput = now
    if idle {
      idle = false
      session.send(.screenPace(idle: false))
    }
  }
  func ping() { lastPing = now }
  func pong() {
    if lastPing > 0 {
      rtt = min(3000, (now - lastPing) * 1000)
      lastPing = 0
    }
  }
  func cursor(_ p: CGPoint) {
    cursorPoint = p
    view?.cursor(p, shape: shape)
  }
  func handle(_ msg: ToPhone) {
    switch msg {
    case .displays(let items, let id, let pin):
      displays = items
      if id != 0 && !items.isEmpty { selected = id }
      pinned = pin
      view?.geometry(displaySize)
      publish()
    case .cursorShape(let kind):
      guard active else { return }
      shape = kind
      cursor(cursorPoint)
    case .screenFailed(let error):
      guard active else { return }
      clear()
      let parts = error.split(separator: ":", maxSplits: 1)
      let kind = parts.first.map(String.init) ?? ""
      reason =
        ["permission", "capture", "display", "crop", "encoder"].contains(kind) ? kind : "capture"
      if parts.count == 2 && (Int32(parts[1]) != nil || parts[1] == "timeout") {
        reason += ":" + parts[1]
      }
      publish()
    case .screenTail(let id):
      if let epoch, id &- epoch < 0x0100_0000 { receiver.noteTail(id, now: now * 1000) }
    case .screenView(let width, let height, let codec, let id, _, let crop, let base):
      // The ordered stream announcement is authoritative even if topology arrives late.
      guard active, width > 0, height > 0 else { return }
      guard ["hevc", "h264"].contains(codec) else { return fail("decode") }
      selected = id
      streamDisplay = id
      fallback = CGSize(width: width, height: height)
      view?.geometry(displaySize)
      if epoch != base {
        visible = false
        retries = 0
        stage = "receiving"
        self.codec = codec
        epoch = base
        receiver = VideoReceiver(first: base)
        ack = VideoACK()
        previousReceived = 0
        previousMissing = 0
        previousRecovered = 0
        previousLost = 0
        pendingPicture = nil
        lastPresented = nil
        lastPicture = nil
        crops = [:]
        arrivals = [:]
        started = now
        requests = 0
        view?.clear()
        decoder = ClefRemoteDecoder(
          hevc: codec == "hevc",
          output: { [weak self] header, sample in
            guard let self, self.epoch == base else { return }
            self.output(header, sample)
          },
          failed: { [weak self] fused, code in
            guard let self, self.epoch == base else { return }
            if fused {
              if codec == "hevc" && !self.h264Only {
                self.h264Only = true
                self.clear()
                self.start()
              } else {
                self.fail("decode:\(code)")
              }
            } else {
              self.session.send(.requestKeyframe)
            }
          })
        publish()
      }
      crops[crop.id] = crop.rect
      if let (header, sample) = pendingPicture, header.cropId == crop.id {
        present(header, sample)
      }
      if crops.count > 128 { crops = crops.filter { crop.id &- $0.key < 96 } }
      let pending = early
      early = []
      for p in pending where p.frameId &- base < 0x0100_0000 { receive(p) }
    default: break
    }
  }
  private var transport = ""
  func piece(_ data: Data, via: String) {
    guard active, let p = try? VideoPiece(data: Data(data.dropFirst())) else { return }
    transport = via
    bytes += data.count
    if let epoch, p.frameId &- epoch < 0x0100_0000 {
      receive(p)
    } else if early.count < 5400 && (epoch == nil || Int32(bitPattern: p.frameId &- epoch!) > 0) {
      early.append(p)
    }
  }
  private func receive(_ p: VideoPiece) {
    if arrivals[p.frameId] == nil { arrivals[p.frameId] = now }
    receiver.ingest(p, now: now * 1000)
  }
  private func drain() {
    guard active else { return }
    let t = now
    for f in receiver.poll(now: t * 1000, rtt: rtt, feedback: session.feedback) {
      if stage == "receiving" { stage = "decoding" }
      decoder?.submit(f)
    }
    if ack.mask != 0 && t - lastACK >= 0.12 {
      session.feedback(ack.feedback)
      lastACK = t
    }
    if !idle && route != .lan && t - lastInput >= 45 {
      idle = true
      session.send(.screenPace(idle: true))
    }
    // A stream without metadata cannot be repaired by keyframes alone.
    if !visible && epoch == nil && t - started > 8 {
      guard requests == 0 else { return fail("metadata") }
      requests += 1
      started = t
      requestScreen()
    } else if !visible && epoch != nil && t - started > 1.5 {
      guard requests < 5 else {
        if lastPresented != nil { return fail("render") }
        return fail(
          stage == "decoding" ? "decode" : (receiver.received == 0 ? "transport" : "assembly"))
      }
      requests += 1
      started = t
      session.send(.requestKeyframe)
    }
    if visible && t - lastEnqueue > 2 && (!arrivals.isEmpty || receiver.lost > lostAtEnqueue) {
      visible = false
      stage = "receiving"
      requests = 0
      started = t
      session.send(.requestKeyframe)
    }
    let duration = t - lastReport
    guard duration >= 1 else { return }
    let missing = receiver.requested + receiver.recovered
    let count = receiver.received - previousReceived
    let dropped = receiver.lost - previousLost
    let loss = min(
      1,
      max(
        Double(dropped) / Double(max(1, frameCount + dropped)),
        Double(missing - previousMissing)
          / Double(max(1, count + receiver.recovered - previousRecovered))))
    previousLost = receiver.lost
    previousRecovered = receiver.recovered
    previousMissing = missing
    previousReceived = receiver.received
    session.send(.screenReport(loss: loss, rttMs: rtt, rxBps: Int(Double(bytes) * 8 / duration)))
    fps = Int((Double(frameCount) / duration).rounded())
    bytes = 0
    frameCount = 0
    lastReport = t
    arrivals = arrivals.filter { t - $0.value < 1 }
    publish()
    latency.removeAll()
  }
  private func output(_ header: VideoPiece, _ sample: CMSampleBuffer) {
    ack.decoded(header.frameId)
    if header.ackReq {
      session.feedback(ack.feedback)
      lastACK = now
    }
    present(header, sample)
  }
  // UDP video can beat the reliable crop announcement. Keep only the newest picture.
  private func present(_ header: VideoPiece, _ sample: CMSampleBuffer) {
    guard lastPresented.map({ Int32(bitPattern: header.frameId &- $0) > 0 }) ?? true else { return }
    guard let rect = crops[header.cropId] else {
      pendingPicture = (header, sample)
      return
    }
    pendingPicture = nil
    lastPresented = header.frameId
    lastPicture = sample
    lastRect = rect
    if !visible { stage = "displaying" }
    view?.present(sample, rect: rect)
    if let start = arrivals.removeValue(forKey: header.frameId) {
      latency.append((now - start) * 1000)
    }
  }
  func enqueued() {
    lostAtEnqueue = receiver.lost
    lastEnqueue = now
    frameCount += 1
  }
  func displayed() {
    guard active, !visible else { return }
    visible = true
    stage = "playing"
    publish()
  }
  func layerFailed(_ code: Int) {
    guard active else { return }
    retries += 1
    if retries > 3 { return fail("render:\(code)") }
    visible = false
    stage = "displaying"
    started = now
    session.send(.requestKeyframe)
  }
  private func fail(_ error: String) {
    suspend()
    reason = error
    publish()
  }
  private func publish() {
    let state = reason.isEmpty ? stage : reason
    if lastStage != state {
      lastStage = state
      log.info("video \(state, privacy: .public) \(self.codec, privacy: .public)")
    }
    let key = String(state.prefix(while: { $0 != ":" }))
    if [
      "receiving", "decoding", "displaying", "playing", "decode", "render", "metadata", "transport",
      "assembly",
    ].contains(key) {
      session.send(.videoStatus(stage: key, fps: fps))
    }
    let sorted = latency.sorted()
    var fields: [String: Any] = [
      "transport": transport, "stage": stage, "codec": codec, "relayed": session.relayed,
      "fps": fps, "rtt": Int(rtt), "route": route.rawValue,
      "error": reason, "screen": active,
      "selected": selected, "pinned": pinned ?? 0,
      "displays": displays.map { ["id": $0.id, "name": $0.name] as [String: Any] },
      "recovered": receiver.recovered, "lost": receiver.lost,
    ]
    if !sorted.isEmpty {
      fields["receiveToDisplayP50Ms"] = sorted[sorted.count / 2]
      fields["receiveToDisplayP95Ms"] = sorted[sorted.count * 95 / 100]
    }
    notify?(fields)
  }
}
