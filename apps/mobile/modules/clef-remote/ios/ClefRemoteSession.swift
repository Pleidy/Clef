import ClefRemoteKit
import Foundation
import Network
import UIKit

final class ClefRemoteSession: VideoTransport {
  var screenFPS: Int { UIScreen.main.maximumFramesPerSecond }
  static let shared = ClefRemoteSession()
  var notify: ((String) -> Void)?
  private var tcp: RemoteLink?, udp: NWConnection?
  private var config: PhoneRelay?, relay: RemoteRelay?
  private var targets = [NWEndpoint]()
  private var reconnect = RemoteReconnect()
  private var work: DispatchWorkItem?, probeTimeout: DispatchWorkItem?, candidate: NWConnection?
  private let monitor = NWPathMonitor()
  private(set) var cellular = false
  var relayed: Bool { tcp?.relayed == true }
  private var background = UIBackgroundTaskIdentifier.invalid
  private var pendingMove: (x: Float, y: Float, absolute: Bool, seq: UInt32)?
  private var moveTimer: DispatchWorkItem?
  private var lastMove = 0.0
  private var browser: NWBrowser?
  private var routes = [NWEndpoint]()
  private var host = "", device = "", auth = Data()
  private var channel: RemoteChannel?
  private var session: UInt32 = 0, seq: UInt32 = 0
  private var ready = false, datagrams = false
  private var last = 0.0, lastCursor = 0.0
  private var timer: Timer?
  private var prediction = Prediction()
  lazy var video = PhoneVideo(self)
  lazy var files = ClefRemoteFiles(self)
  lazy var audio = ClefRemoteAudio(self)
  var event: (([String: Any]) -> Void)?
  private(set) var locked = false
  private weak var password: UIAlertController?
  func unlock() {
    guard locked, ready, control, foreground, let presenter = ClefRemoteFiles.presenter else {
      return
    }
    send(.unlockWake)
    let alert = UIAlertController(
      title: "唤醒并输入密码", message: "仅通过加密连接直输到当前 Mac 锁屏。", preferredStyle: .alert)
    alert.addTextField { field in
      field.isSecureTextEntry = true
      field.autocorrectionType = .no
      field.spellCheckingType = .no
      field.textContentType = .oneTimeCode
      field.placeholder = "Mac 登录密码"
    }
    alert.addAction(
      UIAlertAction(title: "取消", style: .cancel) { [weak alert] _ in
        alert?.textFields?.first?.text = nil
      })
    alert.addAction(
      UIAlertAction(title: "输入并回车", style: .default) { [weak self, weak alert] _ in
        guard let field = alert?.textFields?.first else { return }
        defer { field.text = nil }
        guard let self, self.locked, self.password === alert, let value = field.text, !value.isEmpty
        else { return }
        self.send(.unlock(password: value))
      })
    password = alert
    presenter.present(alert, animated: true)
  }
  private func dismissPassword() {
    password?.textFields?.first?.text = nil
    password?.dismiss(animated: false)
    password = nil
  }
  func feedback(_ f: VideoFeedback) {
    guard ready else { return }
    let data = f.data
    transmit(data, lossy: datagrams && data.count < 1180)
  }
  private(set) var control = false
  private var now: Double { ProcessInfo.processInfo.systemUptime }
  private var foreground = true
  private init() {
    monitor.pathUpdateHandler = { [weak self] path in
      guard let self, path.status == .satisfied else { return }
      self.cellular = path.usesInterfaceType(.cellular)
      if self.reconnect.changed(cellular: self.cellular), !self.auth.isEmpty {
        self.retry(immediate: true)
      }
    }
    monitor.start(queue: .main)
    NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { [self] _ in
      dismissPassword()
      audio.stop()
      send(.releaseAll)
      video.suspend()
      foreground = false
      reconnect.suspend(now)
      guard ready else {
        clear()
        return
      }
      endBackground()
      background = UIApplication.shared.beginBackgroundTask(withName: "ClefRemote") { [weak self] in
        self?.expire()
      }
      let token = background
      DispatchQueue.main.asyncAfter(deadline: .now() + 25) {
        if self.background == token && !self.foreground { self.expire() }
      }
    }
    NotificationCenter.default.addObserver(
      forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
    ) { [self] _ in
      foreground = true
      endBackground()
      guard !auth.isEmpty else { return }
      switch reconnect.resume(now, live: ready, relay: relayed) {
      case .connect: retry(immediate: true)
      case .probe(let timeout): testLive(timeout)
      case .race:
        testLive(1.2)
        race()
      }
    }
  }
  private func endBackground() {
    if background != .invalid {
      UIApplication.shared.endBackgroundTask(background)
      background = .invalid
    }
  }
  private func expire() {
    if !foreground { clear() }
    endBackground()
  }
  private func testLive(_ timeout: Double) {
    let task = DispatchWorkItem { [weak self] in self?.retry(immediate: true) }
    probeTimeout = task
    send(.ping)
    DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: task)
  }
  // Race only a direct handshake. Sending hello commits the takeover.
  private func race() {
    guard let endpoint = tcp?.direct?.endpoint else { return }
    let fresh = NWConnection(to: endpoint, using: .tcp)
    candidate = fresh
    fresh.stateUpdateHandler = { [weak fresh] state in
      guard case .ready = state, let fresh, self.candidate === fresh,
        let crypto = try? RemoteCrypto()
      else { return }
      let offer = crypto.offer(host: self.host, id: self.device)
      guard let bytes = try? JSONEncoder().encode(offer) else { return }
      fresh.writeFrame(bytes, established: false)
      fresh.readFrame(established: false) { data in
        guard self.candidate === fresh, let data,
          let answer = try? JSONDecoder().decode(Answer.self, from: data),
          let ch = try? crypto.finish(offer, answer, auth: self.auth)
        else { return }
        self.candidate = nil
        fresh.stateUpdateHandler = nil
        self.clear()
        let link = RemoteLink(fresh)
        self.tcp = link
        self.channel = ch
        self.hello(link)
      }
    }
    fresh.start(queue: .main)
  }
  func connect(
    _ host: String, _ device: String, _ secret: String, _ port: Int, _ addresses: [String],
    _ relayJSON: String
  ) {
    disconnect("connecting")
    guard let key = Data(base64Encoded: secret), key.count == 32, let raw = UInt16(exactly: port),
      raw > 0, let port = NWEndpoint.Port(rawValue: raw)
    else { return disconnect("offline") }
    self.host = host
    self.device = device
    auth = key
    config = try? JSONDecoder().decode(PhoneRelay.self, from: Data(relayJSON.utf8))
    targets = []
    for a in addresses {
      if let ip = IPv4Address(a) {
        let bytes = Array(ip.rawValue)
        guard
          bytes[0] == 10 || (bytes[0] == 192 && bytes[1] == 168)
            || (bytes[0] == 172 && (16...31).contains(bytes[1]))
            || (bytes[0] == 100 && (64...127).contains(bytes[1]))
        else { continue }
      } else {
        guard let ip = IPv6Address(a),
          ip.rawValue.starts(with: [0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0])
        else { continue }
      }
      targets.append(.hostPort(host: .init(a), port: port))
    }
    begin()
  }
  private var browseUntil = 0.0
  private func begin() {
    guard foreground, !auth.isEmpty else { return }
    browseUntil = now + 0.5
    routes = targets
    let b = NWBrowser(
      for: .bonjourWithTXTRecord(type: "_clef-remote._tcp", domain: nil), using: .tcp)
    browser = b
    b.browseResultsChangedHandler = { [weak b] results, _ in
      guard b != nil, self.browser === b, !self.ready else { return }
      for result in results {
        guard case .bonjour(let txt) = result.metadata, txt["id"] == self.host else { continue }
        if !self.routes.contains(result.endpoint) && self.tcp?.direct?.endpoint != result.endpoint {
          self.routes.insert(result.endpoint, at: 0)
        }
      }
      if self.tcp == nil && !self.routes.isEmpty { self.next() }
    }
    b.start(queue: .main)
    if !routes.isEmpty { next() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak b] in
      if b != nil, self.browser === b && !self.ready && self.tcp == nil { self.fallback() }
    }
  }
  private func fallback() {
    browser?.cancel()
    browser = nil
    let old = tcp
    tcp = nil
    old?.cancel()
    channel = nil
    guard let config, config.credential.deviceId == device,
      config.config.roomId == config.credential.roomId,
      let socket = RemoteRelay(
        config: config.config, auth: auth, computer: false,
        sign: { deployment, nonce, reply in
          guard deployment == config.credential.deploymentId else { return reply(nil) }
          reply(
            try? config.credential.response(
              nonce: nonce, now: Int(Date().timeIntervalSince1970 * 1000)))
        })
    else { return retry() }
    relay = socket
    socket.onPeer = { [weak socket] link in
      guard let socket, self.relay === socket else { return }
      self.tcp = link
      link.video = { [weak link] data in
        guard let link, link === self.tcp, self.ready,
          let packet = try? self.channel?.open(data, lossy: true), packet.first == 3
        else { return }
        self.video.piece(packet, via: "WSS")
      }
      self.handshake(link)
    }
    socket.onClose = { [weak socket] code in
      guard let socket, self.relay === socket else { return }
      if code == 4002 {
        self.disconnect("replaced")
      } else if code == 4000 && socket.revoked {
        self.disconnect("unauthorized")
      } else {
        self.retry()
      }
    }
    socket.start()
    DispatchQueue.main.asyncAfter(deadline: .now() + 9) { [weak socket] in
      if let socket, self.relay === socket, !self.ready { self.retry() }
    }
  }
  private func next() {
    guard !routes.isEmpty else {
      if now >= browseUntil { fallback() }
      return
    }
    let options = NWProtocolTCP.Options()
    options.noDelay = true
    let c = NWConnection(to: routes.removeFirst(), using: NWParameters(tls: nil, tcp: options))
    let link = RemoteLink(c)
    tcp = link
    c.stateUpdateHandler = { [weak link] state in
      guard let c = link, c === self.tcp else { return }
      switch state {
      case .ready: self.handshake(c)
      case .failed, .cancelled: self.failed(c)
      default: break
      }
    }
    c.start(queue: .main)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
      if link === self.tcp && !self.ready { self.failed(link) }
    }
  }
  private func failed(_ c: RemoteLink) {
    guard c === tcp else { return }
    if ready || c.relayed { return retry() }
    tcp = nil
    channel = nil
    c.cancel()
    next()
  }
  private struct HandshakeError: Decodable { let v: Int, error: String }
  private func handshake(_ c: RemoteLink) {
    do {
      let crypto = try RemoteCrypto()
      let offer = crypto.offer(host: host, id: device)
      c.writeFrame(try JSONEncoder().encode(offer), established: false)
      c.readFrame(established: false) { [self] data in
        guard tcp === c else { return }
        if let data, let error = try? JSONDecoder().decode(HandshakeError.self, from: data),
          error.v == 1, error.error == "not_authorized"
        {
          return disconnect("unauthorized")
        }
        guard let data, let a = try? JSONDecoder().decode(Answer.self, from: data),
          let ch = try? crypto.finish(offer, a, auth: auth)
        else { return failed(c) }
        channel = ch
        hello(c)
      }
    } catch { failed(c) }
  }
  private func hello(_ c: RemoteLink) {
    transmit(try? ToHost.hello(features: RemoteFeature.input.map(\.rawValue)).encoded())
    read(c)
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
      if self.tcp === c && !self.ready { self.retry() }
    }
  }
  private func read(_ c: RemoteLink) {
    c.readFrame(established: true) { [self] data in
      guard c === tcp else { return }
      do {
        guard let data, let frame = try channel?.open(data) else { throw RemoteError.invalid }
        last = now
        if frame.first == 3 && ready {
          video.piece(frame, via: "TCP")
        } else if frame.first == 7 && ready {
          files.transfer.receive(frame)
        } else if frame.first == 5 && ready {
          try cursor(frame)
        } else {
          let msg = try ToPhone.decode(frame)
          if !ready {
            guard case .hello(let features, let port, let id, let allowed) = msg else {
              throw RemoteError.invalid
            }
            ready = true
            reconnect.connected()
            seq = 0
            session = id
            control = allowed
            prediction = Prediction()
            browser?.cancel()
            browser = nil
            notify?(allowed ? "connected" : "permission")
            if foreground { video.connected(c, features: features) }
            files.connect(host + "." + device)
            if features.contains("udp"),
              case .hostPort(let address, _) = c.direct?.currentPath?.remoteEndpoint,
              let port = NWEndpoint.Port(rawValue: port)
            {
              probe(address, port)
            }
            timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [self] _ in
              if probeTimeout == nil && now - last > 2.5 { return retry() }
              video.ping()
              send(.ping)
            }
            timer?.tolerance = 0.25
          } else {
            switch msg {
            case .pong:
              video.pong()
              if probeTimeout != nil {
                probeTimeout?.cancel()
                probeTimeout = nil
                candidate?.cancel()
                candidate = nil
                if foreground { video.start() }
              }
            case .ping: send(.pong)
            case .udpOK:
              datagrams = true
              lastCursor = now
            case .replaced: return disconnect("replaced")
            case .permissions(let allowed):
              control = allowed
              notify?(allowed ? "connected" : "permission")
            case .lockState(let value):
              locked = value
              if !locked { dismissPassword() }
              event?(["locked": value])
            case .notice(let text): event?(["notice": text])
            case .privacyScreen(let on): event?(["privacy": on])
            case .clipboard(let content): files.clipboard(content)
            case .clipboardNone: event?(["notice": "电脑剪贴板没有可读取的内容，或当前处于安全输入状态。"])
            case .transfer(let m): files.transfer.accept(m)
            case .dictation(let phase): audio.phase(phase)
            case .live(let text, let pending): event?(["caption": text + pending])
            case .level(let rms): event?(["rms": rms])
            case .typed(let text): event?(["caption": text])
            default: video.handle(msg)
            }
          }
        }
        read(c)
      } catch { failed(c) }
    }
  }
  private func cursor(_ frame: Data) throws {
    guard video.active else { return }
    prediction.align(try RemoteCursor(data: Data(frame.dropFirst())))
    video.cursor(prediction.normalized)
    lastCursor = now
  }
  private func probe(_ address: NWEndpoint.Host, _ port: NWEndpoint.Port) {
    let u = NWConnection(host: address, port: port, using: .udp)
    udp = u
    u.start(queue: .main)
    transmit(Data([4]), lossy: true)
    func listen() {
      u.receiveMessage { [self] data, _, _, error in
        guard udp === u else { return }
        guard error == nil, let data else {
          datagrams = false
          return
        }
        if let frame = try? channel?.unpack(data, session: session) {
          if frame.first == 3 {
            video.piece(frame, via: "UDP")
          } else if frame.first == 5 {
            try? cursor(frame)
          }
        }
        listen()
      }
    }
    listen()
  }
  func disconnect(_ reason: String = "closed") {
    clear(resetOptions: true)
    endBackground()
    config = nil
    targets = []
    auth.resetBytes(in: 0..<auth.count)
    auth.removeAll()
    notify?(reason)
  }
  private func retry(immediate: Bool = false) {
    clear()
    guard !auth.isEmpty, foreground else { return }
    notify?("reconnecting")
    let task = DispatchWorkItem { [weak self] in self?.begin() }
    work = task
    DispatchQueue.main.asyncAfter(
      deadline: .now() + (immediate ? 0 : reconnect.retry()), execute: task)
  }
  private func clear(resetOptions: Bool = false) {
    dismissPassword()
    locked = false
    audio.reset()
    files.disconnect()
    work?.cancel()
    work = nil
    probeTimeout?.cancel()
    probeTimeout = nil
    candidate?.cancel()
    candidate = nil
    moveTimer?.cancel()
    moveTimer = nil
    pendingMove = nil
    video.reset(resetOptions: resetOptions)
    let established = ready
    ready = false
    if established { transmit(try? ToHost.releaseAll.encoded()) }
    control = false
    datagrams = false
    timer?.invalidate()
    timer = nil
    browser?.cancel()
    browser = nil
    routes = []
    let old = tcp
    tcp = nil
    let socket = relay
    relay = nil
    socket?.close()
    old?.cancel()
    udp?.cancel()
    udp = nil
    channel = nil

  }
  func transmit(_ data: Data?, lossy: Bool = false) {
    guard let channel, let data, let tcp else { return }
    do {
      if lossy, let udp {
        udp.send(content: try channel.datagram(data, session: session), completion: .idempotent)
      } else {
        tcp.writeFrame(try channel.seal(data), established: true)
      }
    } catch { failed(tcp) }
  }
  func send(_ msg: ToHost) {
    guard ready else { return }
    switch msg {
    case .releaseAll: flushMove()
    case .ping, .pong, .screen, .screenCrop, .showDisplay, .videoStatus, .screenReport,
      .requestKeyframe, .screenPace, .transfer, .clipboardGet, .clipboard, .unlockWake:
      break
    default: guard foreground, control else { return }
    }
    transmit(try? msg.encoded())
  }
  private func flushMove() {
    moveTimer?.cancel()
    moveTimer = nil
    guard let move = pendingMove else { return }
    pendingMove = nil
    guard ready, foreground, control else { return }
    lastMove = now
    transmit(
      Data([2]) + RemotePointer.move(move.x, move.y, absolute: move.absolute, seq: move.seq).data)
  }
  private func queueMove(_ x: Float, _ y: Float, absolute: Bool) {
    if let prior = pendingMove, prior.absolute != absolute { flushMove() }
    // Absolute samples replace one another. Relative relay samples accumulate.
    pendingMove =
      absolute
      ? (x, y, true, seq) : ((pendingMove?.x ?? 0) + x, (pendingMove?.y ?? 0) + y, false, seq)
    guard moveTimer == nil else { return }
    let remaining = (absolute ? 1.0 / 60 : 1.0 / 30) - (now - lastMove)
    guard remaining > 0 else { return flushMove() }
    let task = DispatchWorkItem { [weak self] in self?.flushMove() }
    moveTimer = task
    DispatchQueue.main.asyncAfter(deadline: .now() + remaining, execute: task)
  }
  func actions(_ list: [PadAction]) {
    guard ready, foreground else { return }
    if !list.isEmpty { video.activity() }
    for action in list {
      switch action {
      case .pinch(let scale, let from, let to):
        (video.view as? ClefRemoteView)?.zoom(scale, from: from, to: to)
      case .move(let rawX, let rawY, let a):
        guard control else { continue }
        let mapped = (video.view as? ClefRemoteView)?.mapPoint(rawX, rawY)
        let x = a ? Float(mapped?.x ?? CGFloat(rawX)) : rawX
        let y = a ? Float(mapped?.y ?? CGFloat(rawY)) : rawY
        seq &+= 1
        let move = RemotePointer.move(x, y, absolute: a, seq: seq)
        if video.active {
          prediction.move(x: x, y: y, absolute: a, seq: seq, display: video.displaySize)
          video.cursor(prediction.normalized)
        }
        if a {
          queueMove(x, y, absolute: true)
          continue
        }
        if pendingMove?.absolute == true { flushMove() }
        if video.active && datagrams && now - lastCursor > 2 {
          lastCursor = now
          transmit(Data([4]), lossy: true)
          datagrams = false
        }
        if relayed {
          queueMove(x, y, absolute: false)
        } else {
          transmit(Data([2]) + move.data, lossy: datagrams && !a)
        }
      case .scroll(let x, let y, let p):
        guard control else { continue }
        flushMove()
        transmit(Data([2]) + RemotePointer.scroll(x, y, phase: p).data, lossy: false)
      case .button(let r, let d, let c):
        flushMove()
        send(.button(right: r, down: d, count: c))
      case .chord(let chord): send(.chord(value: chord))
      }
    }
  }
}
