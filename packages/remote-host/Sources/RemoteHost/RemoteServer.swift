import AppKit
import ClefRemoteKit
import Network

private final class Peer {
  let tcp: RemoteLink
  var bound: Device?
  var lastCursor = 0.0
  var device: Device?
  var channel: RemoteChannel?
  var udp: NWConnection?
  let session = UInt32.random(in: 1...UInt32.max)
  var last = ProcessInfo.processInfo.systemUptime
  var control = false
  var retired = false
  var seq: UInt32 = 0
  var processed: UInt32 = 0
  var pendingBytes = 0, videoLimit = 512 * 1024
  var reliableVideo = false, capturing = false
  var stage = "handshake", codec = ""
  var lastLoss = -Double.infinity
  var renderedFPS: Int?
  var retryKey = false, warnedSpaces = false
  var congested = false
  var features = [String]()
  func video(_ pieces: [VideoPiece]) {
    if tcp.congested || pendingBytes > videoLimit {
      retryKey = retryKey || pieces.first?.keyframe == true
      congested = true
      return
    }
    for p in pieces {
      let frame = Data([3]) + p.data
      let socket: NWConnection
      let bytes: Data
      do {
        guard let channel else { return }
        if tcp.relayed {
          tcp.writeFrame(try channel.seal(frame, lossy: true), established: true, video: true)
          continue
        } else if let udp, !reliableVideo {
          socket = udp
          bytes = try channel.datagram(frame, session: session)
        } else {
          guard let direct = tcp.direct else { return }
          socket = direct
          bytes = try RemoteFrame.frame(channel.seal(frame), established: true)
        }
      } catch {
        tcp.cancel()
        return
      }
      let count = bytes.count
      pendingBytes += count
      socket.send(
        content: bytes,
        completion: .contentProcessed { [weak self] error in
          self?.pendingBytes -= count
          if error != nil && socket === self?.udp {
            self?.reliableVideo = true
            self?.retryKey = true
          }
          if error != nil && socket === self?.tcp.direct { socket.cancel() }
        })
    }
  }
  init(_ tcp: RemoteLink) { self.tcp = tcp }
  func sendData(_ data: Data) {
    guard let bytes = try? channel?.seal(data) else { return tcp.cancel() }
    tcp.writeFrame(bytes, established: true)
  }
  func send(_ m: ToPhone, close: Bool = false) {
    guard let data = try? m.encoded(), let sealed = try? channel?.seal(data) else {
      return tcp.cancel()
    }
    tcp.writeFrame(sealed, established: true, close: close)
  }
  func cursor(_ cursor: RemoteCursor) {
    if tcp.relayed {
      let t = ProcessInfo.processInfo.systemUptime
      guard t - lastCursor >= 1.0 / 30 else { return }
      lastCursor = t
    }
    let frame = Data([5]) + cursor.data
    if let udp, let data = try? channel?.datagram(frame, session: session) {
      udp.send(content: data, completion: .idempotent)
    } else if let data = try? channel?.seal(frame) {
      tcp.writeFrame(data, established: true)
    }
  }
}
final class RemoteServer {
  private let input = RemoteInput()
  private let privacy = RemotePrivacy(), files = HostFiles(), speech = RemoteDictation()
  private var rtt = 0, videoFrames = Set<UInt32>()
  func sendFiles(_ id: String, _ paths: [String]) {
    guard let p = active, p.device?.deviceId == id, p.features.contains("files"),
      paths.count <= 1000
    else { return }
    files.enqueue(paths.map { URL(fileURLWithPath: $0) })
  }
  private func bind(_ p: Peer, _ device: Device) {
    files.send = { [weak p] in p?.send($0) }
    files.binary = { [weak p] in p?.sendData($0) }
    speech.send = { [weak p] in p?.send($0) }
    speech.type = { [weak self, weak p] text in
      guard let self, let p, p === self.active, p.control, !RemotePrivacy.sensitive else { return }
      self.input.text(text, false)
    }
    files.attach(device.deviceId + "." + String(device.generation), relay: p.tcp.relayed)
    p.send(.lockState(locked: RemotePrivacy.locked))
    p.send(.privacyScreen(on: false))
  }
  private let displays = RemoteDisplays(), power = RemoteStayAwake()
  private var screen: RemoteScreen?
  private var streamBase: UInt32 = 0
  private var stayAwake = false, quality = "auto"
  private var previousPoint: CGPoint?
  private var heartbeat: Timer?, cursorTimer: Timer?
  private struct SessionState: Equatable {
    let stage: String
    let udp, control, locked: Bool
  }
  private var reported: SessionState?
  private func stopCursor() {
    cursorTimer?.invalidate()
    cursorTimer = nil
    previousPoint = nil
    videoFrames.removeAll()
    ticks = 0
  }
  private func begin(_ request: ScreenRequest?) {
    stopCursor()
    screen?.stop()
    screen = nil
    streamBase &+= 0x0100_0000
    active?.stage = request == nil ? "off" : "waiting"
    active?.codec = ""
    active?.capturing = false
    active?.renderedFPS = nil
    active?.lastLoss = -.infinity
    active?.retryKey = false
    guard let request, let p = active, p.features.contains("screen") else { return }
    guard let display = displays.current else {
      p.stage = "display"
      return p.send(.screenFailed(reason: "display"))
    }
    p.videoLimit = request.route == .lan && !p.tcp.relayed ? 1536 * 1024 : 512 * 1024
    let epoch = streamBase
    let service = RemoteScreen(
      display: display, request: request, quality: quality, first: epoch,
      notice: { [weak self, weak p] msg in
        DispatchQueue.main.async {
          guard let self, let p, p === self.active, self.streamBase == epoch else { return }
          switch msg {
          case .screenView(_, _, let codec, _, _, _, _):
            p.codec = codec
            if p.stage == "waiting" { p.stage = "captureReady" }
          case .screenFailed(let reason):
            self.stopCursor()
            self.screen = nil
            p.capturing = false
            p.stage = reason
            p.renderedFPS = 0
            if reason.hasPrefix("permission") { RemoteTCC.check(capture: false) }
          default: break
          }
          p.send(msg)
        }
      },
      video: { [weak self, weak p] pieces in
        DispatchQueue.main.async {
          guard let self, let p, p === self.active, self.streamBase == epoch, self.screen != nil
          else { return }
          if let first = pieces.first {
            if !p.capturing {
              p.capturing = true
              RemoteTCC.check(capture: true)
            }
            if p.stage == "captureReady" { p.stage = "sending" }
            self.videoFrames.insert(first.frameId)
          }
          p.video(pieces)
        }
      })
    screen = service
    service.start(excludedWindowIDs: privacy.ids) { [weak self, weak service] in
      guard let self, let service, self.screen === service else { return }
      self.startCursor()
    }
  }
  private func feedback(_ value: VideoFeedback, from p: Peer) {
    guard let screen else { return }
    if case .lost(let frame) = value {
      guard frame &- streamBase < 0x0100_0000 else { return }
      // A small UDP probe can succeed while large video bursts repeatedly fail.
      // Keep LTR for isolated loss, then move recovery and subsequent video to TCP.
      if now - p.lastLoss < 1.5 && !p.reliableVideo && !p.tcp.relayed && p.udp != nil {
        p.reliableVideo = true
        screen.handle(.requestKeyframe)
        return
      }
      p.lastLoss = now
    }
    screen.feedback(value)
  }
  private func report(_ point: CGPoint, _ p: Peer) {
    guard cursorTimer != nil else { return }
    displays.follow(point)
    guard let d = displays.current else { return }
    previousPoint = point
    p.cursor(d.cursor(point, seq: p.processed))
  }
  private func inputMove(_ move: RemotePointer, _ p: Peer) {
    guard p.control, let d = displays.current else { return }
    if case .move(_, _, _, let s) = move {
      guard Int32(bitPattern: s &- p.seq) > 0 else { return }
      p.seq = s
    }
    input.pointer(move, display: d) { [weak p] dest, seq in
      guard let p, p === self.active else { return }
      p.processed = seq
      self.report(dest, p)
    }
  }
  private var tcp, udp: NWListener?
  private var enabled = false, host = "", port: UInt16 = 0
  private var devices = [String: Device]()
  private var active: Peer?
  private var pending = Set<ObjectIdentifier>()
  private var ticks = 0
  private var now: Double { ProcessInfo.processInfo.systemUptime }
  private let pipe: ControlPipe
  private var relay: RelayConfig?
  private var relays = [String: RelayHost]()
  init(_ pipe: ControlPipe) {
    self.pipe = pipe
    privacy.changed = { [weak self] ids in self?.screen?.updateExcludedWindows(ids) }
    privacy.lock = { [weak self] locked in
      if locked {
        self?.speech.cancel()
        self?.active?.send(.dictation(phase: "idle"))
      }
      self?.active?.send(.lockState(locked: locked))
    }
    displays.changed = { [weak self] in
      guard let self, let p = self.active else { return }
      p.send(self.displays.message)
      self.previousPoint = nil
      if let existing = self.screen, existing.display != self.displays.current {
        self.begin(existing.request)
      }
    }
  }
  private func startCursor() {
    guard let p = active, screen != nil, cursorTimer == nil else { return }
    if let kind = displays.cursorShape(reset: true) { p.send(.cursorShape(kind: kind)) }
    cursorTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] _ in
      guard let self, let p = self.active, let screen = self.screen else { return }
      ticks &+= 1
      if p.retryKey && p.pendingBytes < 128 * 1024 && !p.tcp.congested {
        p.retryKey = false
        screen.handle(.requestKeyframe)
      }
      let point = input.location()
      if p.processed == p.seq, point != previousPoint || ticks % 10 == 0 { report(point, p) }
      if ticks % 4 == 0, let kind = displays.cursorShape() { p.send(.cursorShape(kind: kind)) }
    }
  }
  private func startHeartbeat() {
    let timer = Timer(fire: Date(timeIntervalSinceNow: 1), interval: 1, repeats: true) {
      [weak self] _ in self?.beat()
    }
    timer.tolerance = 0.25
    heartbeat = timer
    RunLoop.main.add(timer, forMode: .common)
  }
  private func beat() {
    guard let p = active else { return }
    if now - p.last >= 2 { return disconnect() }
    privacy.poll()
    let control = AXIsProcessTrusted()
    if p.control != control {
      input.releaseAll()
      p.control = control
      p.send(.permissions(control: control))
    }
    p.send(.ping)
    let state = SessionState(
      stage: p.stage, udp: p.udp != nil && !p.reliableVideo,
      control: control, locked: privacy.isLocked)
    guard screen != nil || reported != state else { return }
    reported = state
    emit(
      "telemetry",
      [
        "stage": p.stage, "codec": p.codec, "fps": p.renderedFPS ?? videoFrames.count, "rtt": rtt,
        "relayed": p.tcp.relayed, "udp": state.udp, "idleMs": Int((now - p.last) * 1000),
      ])
    videoFrames.removeAll()
  }
  func quit() -> Never {
    disconnect()
    files.reset()
    power.stop()
    exit(0)
  }
  func disconnect(replaced: Bool = false) {
    heartbeat?.invalidate()
    heartbeat = nil
    reported = nil
    begin(nil)
    speech.cancel()
    files.detach()
    privacy.show(nil)
    rtt = 0
    let old = active
    active = nil
    input.releaseAll()
    if let old {
      old.retired = true
      old.udp?.cancel()
      if replaced { old.send(.replaced, close: true) } else { old.tcp.cancel() }
      emit("session", ["active": false])
    }
  }
  func configure(_ c: Command) {
    if host != c.host || (port != c.port && tcp?.port?.rawValue != c.port) { stop() }
    host = c.host ?? ""
    relay = c.relay
    enabled = c.enabled == true
    port = c.port ?? 0
    stayAwake = c.stayAwake == true
    if let value = c.qualityPreset, value != quality {
      quality = value
      if let current = screen {
        begin(
          ScreenRequest(
            codecs: current.request.codecs, route: current.request.route, fps: current.request.fps))
      }
    }
    setDevices(c.devices ?? Array(devices.values))
  }
  func setDevices(_ list: [Device]) {
    devices.removeAll()
    for d in list where d.authKeyBase64.count == 32 { devices[d.deviceId] = d }
    if let d = active?.device, devices[d.deviceId] != d { disconnect(replaced: true) }
    guard enabled, !devices.isEmpty, !host.isEmpty else { return stop() }
    for (id, r) in relays where r.config != relay || r.device != devices[id] {
      relays[id] = nil
      r.stop()
    }
    if let relay {
      for (n, d) in devices.values.enumerated() where relays[d.deviceId] == nil {
        relays[d.deviceId] = RelayHost(d, relay, pipe, delay: Double(n) * 0.25) {
          [weak self] link, device in
          guard let self, self.devices[device.deviceId] == device else { return link.cancel() }
          let p = Peer(link)
          p.bound = device
          self.read(p)
          DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak p] in
            if let p, p !== self.active { p.tcp.cancel() }
          }
        }
      }
    }
    if tcp == nil { listen() } else { ready() }
  }
  private func stop() {
    files.reset()
    for r in relays.values { r.stop() }
    relays.removeAll()
    power.stop()
    disconnect()
    tcp?.cancel()
    udp?.cancel()
    tcp = nil
    udp = nil
  }
  private func ready() {
    if let t = tcp?.port, let u = udp?.port, t.rawValue > 0, u.rawValue > 0 {
      power.update(stayAwake)
      emit("listening", ["port": t.rawValue, "udpPort": u.rawValue])
    }
  }
  private func listen() {
    do {
      let options = NWProtocolTCP.Options()
      options.noDelay = true
      let t = try NWListener(
        using: NWParameters(tls: nil, tcp: options), on: NWEndpoint.Port(rawValue: port) ?? .any)
      let u = try NWListener(using: .udp)
      tcp = t
      udp = u
      t.service = NWListener.Service(
        name: host, type: "_clef-remote._tcp", txtRecord: NWTXTRecord(["id": host]))
      t.newConnectionHandler = { [weak t] c in
        guard t != nil, t === self.tcp, self.pending.count < 32 else { return c.cancel() }
        let p = Peer(RemoteLink(c))
        self.pending.insert(ObjectIdentifier(p))
        c.start(queue: .main)
        self.read(p)
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak p] in
          if let p, p !== self.active { c.cancel() }
        }
      }
      u.newConnectionHandler = { [weak u] c in
        guard u != nil, u === self.udp, let p = self.active, !p.tcp.relayed, self.pending.count < 64
        else {
          return c.cancel()
        }
        self.pending.insert(ObjectIdentifier(c))
        c.start(queue: .main)
        self.receive(c, p)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak p] in
          if c !== p?.udp { c.cancel() }
        }
      }
      for l in [t, u] {
        l.stateUpdateHandler = { [weak l] state in
          guard let l, l === self.tcp || l === self.udp else { return }
          switch state {
          case .ready: self.ready()
          case .failed:
            self.stop()
            if self.port != 0 {
              self.port = 0
              self.listen()
            } else {
              exit(1)
            }
          default: break
          }
        }
        l.start(queue: .main)
      }
    } catch { exit(1) }
  }
  private func read(_ p: Peer) {
    p.tcp.readFrame(established: p.channel != nil) { [self] data in
      do {
        guard let data, enabled, !p.retired else { throw RemoteError.disconnected }
        if let channel = p.channel, let d = p.device {
          guard devices[d.deviceId] == d else { throw RemoteError.unauthorized }
          let frame = try channel.open(data)
          if p !== active {
            guard case .hello(let features) = try ToHost.decode(frame), let port = udp?.port,
              port.rawValue > 0
            else {
              throw RemoteError.invalid
            }
            disconnect(replaced: true)
            active = p
            startHeartbeat()
            pending.remove(ObjectIdentifier(p))
            p.control = AXIsProcessTrusted()
            let negotiated = RemoteFeature.negotiate(features)
            p.send(
              .hello(
                features: negotiated, udpPort: port.rawValue,
                session: p.session, control: p.control))
            p.features = negotiated
            bind(p, d)
            power.wake()
            if negotiated.contains("screen") {
              displays.pin(nil)
            }
            emit("session", ["active": true, "deviceId": d.deviceId, "features": negotiated])
            emit("audit", ["action": "connected", "deviceId": d.deviceId])
          } else if frame.first == 7 && p.features.contains("files") {
            files.receive(frame)
          } else if frame.first == 1 && p.control {
            speech.audio(frame)
          } else if frame.first == 6 {
            feedback(try VideoFeedback(data: frame), from: p)
          } else if frame.first == 2 {
            try pointer(frame, p)
          } else {
            let m = try ToHost.decode(frame)
            switch m {
            case .ping: p.send(.pong)
            case .screen(let request): begin(request)
            case .showDisplay(let id): displays.pin(id)
            case .unlock(let password):
              if p.control, RemotePrivacy.locked, !password.isEmpty, password.utf8.count <= 1024 {
                power.wake()
                input.text(password, true)
                input.handle(.chord(value: RemoteChord("enter")))
              }
            case .unlockWake:
              power.wake()
              p.send(.lockState(locked: RemotePrivacy.locked))
            case .privacyScreen(let on):
              guard p.control || !on else {
                p.send(.privacyScreen(on: false))
                break
              }
              privacy.show(on ? d.name ?? "Clef" : nil)
              p.send(.privacyScreen(on: !privacy.ids.isEmpty))
            case .dictation(let on): if p.control || !on { speech.toggle(on) }
            case .transfer(let m): files.accept(m)
            case .clipboardGet: files.read()
            case .clipboard(let value): files.put(value)
            case .screenReport(_, let ms, _):
              rtt = Int(min(60000, max(0, ms)))
              screen?.handle(
                m, backlog: p.congested || p.tcp.congested || p.pendingBytes > 128 * 1024)
              p.congested = false
            case .videoStatus(let stage, let fps):
              let failed = ["decode", "render", "transport", "metadata", "assembly"].contains(stage)
              if (failed && p.stage == "off")
                || (screen != nil
                  && ["receiving", "decoding", "displaying", "playing"].contains(stage))
              {
                p.stage = stage
                p.renderedFPS = max(0, min(120, fps))
              }
            case .requestKeyframe:
              // udpOK proves only the phone -> Mac direction. Recover over ordered TCP.
              if !p.tcp.relayed { p.reliableVideo = true }
              screen?.handle(m)
            case .screenCrop, .screenPace: screen?.handle(m)
            case .pointerTo(let x, let y, let seq):
              inputMove(.move(x, y, absolute: true, seq: seq), p)
            case .releaseAll: input.releaseAll()
            default:
              if p.control {
                if case .button(_, true, _) = m,
                  (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"]
                    as? Bool == true
                {
                  power.wake()
                }
                input.handle(m) {
                  guard !p.warnedSpaces else { return }
                  p.warnedSpaces = true
                  p.send(.notice(text: "三指切桌面需在 Mac 系统设置 → 键盘 → 键盘快捷键 → 调度中心 中启用“向左/向右移动一个空间”"))
                }
              }
            }
          }
          p.last = now
        } else {
          let o = try JSONDecoder().decode(Offer.self, from: data)
          guard o.host == host, let d = devices[o.id], p.bound == nil || p.bound == d else {
            pending.remove(ObjectIdentifier(p))
            return p.tcp.writeFrame(
              Data(#"{"v":1,"error":"not_authorized"}"#.utf8), established: false, close: true)
          }
          let (answer, ch) = try RemoteCrypto().accept(o, auth: d.authKeyBase64)
          p.device = d
          p.channel = ch
          p.tcp.writeFrame(try JSONEncoder().encode(answer), established: false)
        }
        read(p)
      } catch {
        pending.remove(ObjectIdentifier(p))
        if active === p { disconnect() } else { p.tcp.cancel() }
      }
    }
  }
  private func pointer(_ frame: Data, _ p: Peer) throws {
    let move = try RemotePointer.decode(Data(frame.dropFirst()))
    inputMove(move, p)
  }
  private func receive(_ c: NWConnection, _ p: Peer) {
    c.receiveMessage { [self] data, _, _, err in
      pending.remove(ObjectIdentifier(c))
      guard p === active, err == nil, let data,
        let frame = try? p.channel?.unpack(data, session: p.session)
      else {
        if p === active, p.udp === c, err == nil, data != nil { return receive(c, p) }
        if p.udp === c { p.udp = nil }
        return c.cancel()
      }
      if frame == Data([4]) {
        if p.udp !== c {
          p.udp?.cancel()
          p.udp = c
        }
        p.send(.udpOK)
      } else if c === p.udp, let feedback = try? VideoFeedback(data: frame) {
        self.feedback(feedback, from: p)
      } else if c === p.udp, frame.first == 2 {
        do { try pointer(frame, p) } catch { return receive(c, p) }
      } else {
        return c.cancel()
      }
      p.last = now
      receive(c, p)
    }
  }
}
