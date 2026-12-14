import ClefRemoteKit
import ScreenCaptureKit
import VideoToolbox

// VT may successfully finish a request without producing a sample under rate pressure.
struct EncoderHealth {
  enum Action: Equatable {
    case skip
    case retry(key: Bool)
    case rebuild
    case fail(String)
  }
  private(set) var failures = 0, droppedFirst = 0, drops = 0
  private(set) var allowLowLatency = true

  mutating func issue(
    status: OSStatus, flags: VTEncodeInfoFlags, hasSample: Bool, first: Bool, wasKey: Bool,
    lowLatency: Bool
  ) -> Action? {
    guard status == noErr else { return error(String(status)) }
    guard flags.contains(.frameDropped) || !hasSample else { return nil }
    drops += 1
    guard first || wasKey else { return .skip }
    if first {
      droppedFirst += 1
      if droppedFirst >= 3 {
        guard lowLatency && allowLowLatency else { return .fail("encoder:first-frame-dropped") }
        allowLowLatency = false
        droppedFirst = 0
        return .rebuild
      }
    }
    return .retry(key: wasKey)
  }

  mutating func error(_ code: String) -> Action {
    droppedFirst = 0
    failures += 1
    return failures >= 3 ? .fail("encoder:\(code)") : .retry(key: true)
  }

  mutating func produced() {
    failures = 0
    droppedFirst = 0
  }
}

final class RemoteScreen: NSObject, SCStreamOutput, SCStreamDelegate {
  let display: RemoteDisplay
  let request: ScreenRequest
  private let first: UInt32
  let queue = DispatchQueue(label: "clef.screen", qos: .userInteractive)
  private let repair = RemoteScreenRepair()
  private var rate: RemoteBitrate
  private var stream: SCStream?
  private var encoder: VTCompressionSession?
  private var transfer: RemoteScreenCrop?
  private var timer: DispatchSourceTimer?
  private var codec = "", height = 0
  private var tail: UInt32?
  private var frame: UInt32
  private var crop = ScreenCrop()
  private var lastPixel: CVPixelBuffer?
  private var refinement = StillRefinement()
  private var lastEncode = 0.0, lastExpiry = 0.0, captured = 0.0
  private var idle = false, force = true, dirty = false, ltr = false, stopped = false
  private let diagnostic =
    ProcessInfo.processInfo.environment["CLEF_REMOTE_VIDEO_DIAGNOSTICS"] == "1"
  private var appliedQP: Int?, qpStatus: OSStatus = noErr
  private var lowLatencyEnabled = false, emptyDirty = 0, sampled = 0
  private var encoderStatus: OSStatus = kVTCouldNotFindVideoEncoderErr
  private(set) var pending = 0, submitted = 0
  private(set) var health = EncoderHealth()
  static func displayFPS(_ refresh: Double?) -> Int {
    guard let refresh, refresh.isFinite, refresh > 0 else { return 60 }
    return Int(min(120, max(30, refresh.rounded(.up))))
  }
  private var now: Double { ProcessInfo.processInfo.systemUptime }
  private let notice: (ToPhone) -> Void
  private let video: ([VideoPiece]) -> Void
  init(
    display: RemoteDisplay, request: ScreenRequest, quality: String, first: UInt32,
    notice: @escaping (ToPhone) -> Void, video: @escaping ([VideoPiece]) -> Void
  ) {
    self.display = display
    self.request = request
    self.first = first
    frame = first
    self.notice = notice
    self.video = video
    let displayMaxFPS = Self.displayFPS(CGDisplayCopyDisplayMode(display.id)?.refreshRate)
    rate = RemoteBitrate(
      route: request.route, native: Int(display.frame.width * display.scale),
      fps: min(request.fps, displayMaxFPS),
      quality: request.quality ?? quality)
    super.init()
    height = max(2, Int(display.frame.height * CGFloat(rate.width) / display.frame.width) / 2 * 2)
    repair.send = video
  }
  private var excluded = Set<CGWindowID>()
  private var updatingFilter = false
  func updateExcludedWindows(_ ids: Set<CGWindowID>) {
    queue.async {
      self.excluded = ids
      self.refreshFilter()
    }
  }
  private func refreshFilter() {
    guard let stream, !stopped, !updatingFilter else { return }
    updatingFilter = true
    let ids = excluded
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) {
      [weak self] content, error in
      self?.queue.async { [weak self] in
        guard let self, !self.stopped else { return }
        if let error { return self.captureError(error) }
        guard let content,
          let target = content.displays.first(where: { $0.displayID == self.display.id })
        else { return self.fail("display") }
        let filter = SCContentFilter(
          display: target, excludingWindows: content.windows.filter { ids.contains($0.windowID) })
        stream.updateContentFilter(filter) { [weak self] error in
          self?.queue.async { [weak self] in
            guard let self, !self.stopped else { return }
            self.updatingFilter = false
            if let error { return self.captureError(error) }
            if self.excluded != ids { self.refreshFilter() }
          }
        }
      }
    }
  }
  func start(excludedWindowIDs: Set<CGWindowID> = [], started: @escaping () -> Void) {
    excluded = excludedWindowIDs
    // Preflight may lag a TCC change. Ask ScreenCaptureKit for the actual result.
    let preflight = CGPreflightScreenCaptureAccess()
    queue.asyncAfter(deadline: .now() + 7) { [weak self] in
      guard let self, !self.stopped, self.frame == self.first else { return }
      self.fail(self.lastPixel == nil ? "capture:timeout" : "encoder:timeout")
    }
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) {
      [weak self] content, error in
      self?.queue.async { [weak self] in
        guard let self else { return }
        guard !stopped else { return }
        if let error { return captureError(error) }
        if content == nil && !preflight { return fail("permission") }
        guard let content,
          let target = content.displays.first(where: { $0.displayID == self.display.id })
        else { return fail("display") }
        let filter = SCContentFilter(
          display: target,
          excludingWindows: content.windows.filter { self.excluded.contains($0.windowID) })
        let config = SCStreamConfiguration()
        config.width = Int(display.frame.width * display.scale)
        config.height = Int(display.frame.height * display.scale)
        config.minimumFrameInterval = CMTime(value: 1, timescale: Int32(rate.maximumFPS))
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        config.queueDepth = 4
        config.showsCursor = false
        config.capturesAudio = false
        let capture = SCStream(filter: filter, configuration: config, delegate: self)
        guard configureVideo() else { return }
        do {
          try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
          stream = capture
          view()
          capture.startCapture { [weak self] error in
            self?.queue.async { [weak self] in
              guard let self, !self.stopped else { return }
              if let error { return self.captureError(error) }
              if !self.excluded.isEmpty { self.refreshFilter() }
              let clock = DispatchSource.makeTimerSource(queue: self.queue)
              clock.schedule(
                deadline: .now(), repeating: 1.0 / Double(max(1, self.rate.maximumFPS)),
                leeway: .milliseconds(2))
              clock.setEventHandler { [weak self] in self?.pump() }
              self.timer = clock
              clock.resume()
              DispatchQueue.main.async(execute: started)
            }
          }
        } catch { captureError(error) }
      }
    }
  }
  private func view() {
    notice(
      .screenView(
        width: rate.width, height: height, codec: codec, display: display.id,
        features: ltr ? ["ltr", "crop", "fec"] : ["crop", "fec"], crop: crop, firstFrame: first))
  }
  func stop() { queue.async { self.close() } }
  private func close() {
    stopped = true
    timer?.cancel()
    timer = nil
    stream?.stopCapture(completionHandler: nil)
    stream = nil
    if let encoder { VTCompressionSessionInvalidate(encoder) }
    encoder = nil
    lastPixel = nil
    transfer = nil
  }
  private func fail(_ reason: String) {
    if !stopped {
      notice(.screenFailed(reason: reason))
      close()
    }
  }
  private func captureError(_ error: Error) {
    let code = (error as NSError).code
    fail(
      (code == SCStreamError.Code.userDeclined.rawValue ? "permission:" : "capture:") + String(code)
    )
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    queue.async { self.captureError(error) }
  }
  func handle(_ message: ToHost, backlog: Bool = false) {
    queue.async { [self] in
      guard !stopped else { return }
      switch message {
      case .screenCrop(let rect, let id):
        guard rect.minX.isFinite, rect.minY.isFinite, rect.width.isFinite, rect.height.isFinite
        else { return }
        crop = ScreenCrop(rect, id: id)
        captured = now
        dirty = true
        idle = false
        refinement.motion(now)
        if encoder != nil { view() }
      case .requestKeyframe: force = true
      case .screenPace(let value): idle = value
      case .screenReport(let loss, let rtt, let rx):
        let loss = max(0, min(1, loss))
        let rtt = max(0, min(5000, rtt))
        rate.report(loss: loss, rtt: rtt, rxBps: rx, backlog: backlog, now: now)
        repair.adapt(loss: loss, rtt: rtt)
        if let encoder {
          VTSessionSetProperty(
            encoder, key: kVTCompressionPropertyKey_AverageBitRate, value: rate.bps as NSNumber)
        }
      default: break
      }
    }
  }
  func feedback(_ feedback: VideoFeedback) {
    queue.async { if !self.stopped { self.repair.feedback(feedback, now: self.now * 1000) } }
  }
  func configureVideo() -> Bool {
    dispatchPrecondition(condition: .onQueue(queue))
    do { transfer = try RemoteScreenCrop(width: rate.width, height: height) } catch {
      fail("crop")
      return false
    }
    do { try prepare() } catch {
      fail("encoder:\(encoderStatus)")
      return false
    }
    return true
  }
  private func prepare() throws {
    // Standard hardware rate control avoids large bursts of dropped frames on M1.
    let tryLowLatency =
      health.allowLowLatency
      && ProcessInfo.processInfo.environment["CLEF_REMOTE_LOW_LATENCY"] == "1"
    for candidate in request.codecs.prefix(4) where candidate == "hevc" || candidate == "h264" {
      let kind = candidate == "hevc" ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264
      for lowLatency in tryLowLatency ? [true, false] : [false] {
        var session: VTCompressionSession?
        var spec = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true]
        if lowLatency { spec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true }
        encoderStatus = VTCompressionSessionCreate(
          allocator: nil, width: Int32(rate.width), height: Int32(height), codecType: kind,
          encoderSpecification: spec as CFDictionary, imageBufferAttributes: nil,
          compressedDataAllocator: nil, outputCallback: nil, refcon: nil,
          compressionSessionOut: &session)
        guard encoderStatus == noErr else { continue }
        guard let session else {
          encoderStatus = kVTCouldNotFindVideoEncoderErr
          continue
        }
        let settings: [CFString: Any] = [
          kVTCompressionPropertyKey_RealTime: true,
          kVTCompressionPropertyKey_AllowFrameReordering: false,
          kVTCompressionPropertyKey_AverageBitRate: rate.bps,
          kVTCompressionPropertyKey_ExpectedFrameRate: rate.maximumFPS,
          kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration: 10,
        ]
        ltr =
          VTSessionSetProperty(
            session, key: kVTCompressionPropertyKey_EnableLTR, value: kCFBooleanTrue) == noErr
        encoderStatus = VTSessionSetProperties(
          session, propertyDictionary: settings as CFDictionary)
        if encoderStatus == noErr {
          encoderStatus = VTCompressionSessionPrepareToEncodeFrames(session)
        }
        guard encoderStatus == noErr
        else {
          VTCompressionSessionInvalidate(session)
          continue
        }
        appliedQP = nil
        lowLatencyEnabled = lowLatency
        encoder = session
        codec = candidate
        return
      }
    }
    throw RemoteError.invalid
  }
  private func identical(_ a: CVPixelBuffer, _ b: CVPixelBuffer) -> Bool {
    guard CVPixelBufferGetDataSize(a) == CVPixelBufferGetDataSize(b),
      CVPixelBufferLockBaseAddress(a, .readOnly) == kCVReturnSuccess
    else { return false }
    defer { CVPixelBufferUnlockBaseAddress(a, .readOnly) }
    guard CVPixelBufferLockBaseAddress(b, .readOnly) == kCVReturnSuccess else { return false }
    defer { CVPixelBufferUnlockBaseAddress(b, .readOnly) }
    for i in 0..<CVPixelBufferGetPlaneCount(a) {
      guard let left = CVPixelBufferGetBaseAddressOfPlane(a, i),
        let right = CVPixelBufferGetBaseAddressOfPlane(b, i),
        CVPixelBufferGetBytesPerRowOfPlane(a, i) == CVPixelBufferGetBytesPerRowOfPlane(b, i),
        CVPixelBufferGetHeightOfPlane(a, i) == CVPixelBufferGetHeightOfPlane(b, i)
      else { return false }
      if memcmp(
        left, right, CVPixelBufferGetBytesPerRowOfPlane(a, i) * CVPixelBufferGetHeightOfPlane(a, i))
        != 0
      {
        return false
      }
    }
    return true
  }
  func stream(
    _ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
    of type: SCStreamOutputType
  ) {
    guard !stopped, type == .screen, let pixel = sampleBuffer.imageBuffer,
      let info =
        (CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]])?.first,
      let status = info[.status] as? Int, status == SCFrameStatus.complete.rawValue
    else { return }
    let rects = info[.dirtyRects] as? [CGRect]
    if diagnostic {
      sampled += 1
      if rects?.isEmpty == true { emptyDirty += 1 }
    }
    receive(pixel, dirtyRects: rects)
  }
  func receive(_ pixel: CVPixelBuffer, dirtyRects: [CGRect]? = nil) {
    dispatchPrecondition(condition: .onQueue(queue))
    guard !stopped else { return }
    if let old = lastPixel {
      // Only lock the IOSurfaces if ScreenCaptureKit supplied no change metadata.
      if dirtyRects?.isEmpty ?? identical(old, pixel) { return }
    }
    captured = now
    lastPixel = pixel
    dirty = true
    refinement.motion(now)
    pump()
  }
  private func pump() {
    let t = now
    if let tail, pending == 0, t - lastEncode >= 0.03 {
      notice(.screenTail(frameId: tail))
      self.tail = nil
    }
    if t - lastExpiry >= 0.1 {
      repair.expire(t * 1000)
      lastExpiry = t
    }
    // Serialize startup only when a low-latency fallback can replace this session.
    guard !stopped, let source = lastPixel, let encoder, let transfer,
      pending < (lowLatencyEnabled && frame == first ? 1 : 3),
      t - lastEncode >= 0.95 / Double(rate.fps(idle: idle))
    else { return }
    let qp = dirty || force || repair.refresh ? nil : refinement.next(t)
    guard dirty || force || repair.refresh || qp != nil else { return }
    let pixel: CVPixelBuffer
    if crop.rect == ScreenCrop.full, CVPixelBufferGetWidth(source) == rate.width,
      CVPixelBufferGetHeight(source) == height,
      CVPixelBufferGetPixelFormatType(source) == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    {
      pixel = source
    } else {
      do { pixel = try transfer.apply(source, rect: crop.rect) } catch { return fail("crop") }
    }
    var options = [CFString: Any]()
    let refresh = repair.refresh && ltr && !repair.confirmed.isEmpty && !force
    let wasKey = force || (repair.refresh && !refresh)
    if wasKey {
      options[kVTEncodeFrameOptionKey_ForceKeyFrame] = true
    }
    if refresh { options[kVTEncodeFrameOptionKey_ForceLTRRefresh] = true }
    if ltr && !repair.confirmed.isEmpty {
      options[kVTEncodeFrameOptionKey_AcknowledgedLTRTokens] = repair.confirmed
    }
    // A per-frame BaseFrameQP disables VT rate control for the entire stream.
    let limit = qp ?? 51
    if limit != appliedQP {
      qpStatus = VTSessionSetProperty(
        encoder, key: kVTCompressionPropertyKey_MaxAllowedFrameQP, value: limit as NSNumber)
      if qpStatus == noErr || qpStatus == kVTPropertyNotSupportedErr { appliedQP = limit }
    }
    if diagnostic && (frame == first || frame == first &+ 2) {
      let counters: [String: Any] = [
        "sampled": sampled, "emptyDirty": emptyDirty, "lowLatency": lowLatencyEnabled, "ltr": ltr,
        "qpStatus": qpStatus, "encoderDrops": health.drops, "droppedFirst": health.droppedFirst,
      ]
      DispatchQueue.main.async { emit("telemetry", counters) }
    }
    let region = crop.id
    let timestamp = dirty && captured > 0 ? captured : t
    lastEncode = t
    dirty = false
    force = false
    repair.refresh = false
    submitted += 1
    pending += 1
    let status = VTCompressionSessionEncodeFrame(
      encoder, imageBuffer: pixel,
      presentationTimeStamp: CMTime(seconds: t, preferredTimescale: 1_000_000), duration: .invalid,
      frameProperties: options as CFDictionary, infoFlagsOut: nil
    ) { [weak self] status, flags, sample in
      self?.queue.async { [weak self] in
        guard let self else { return }
        pending -= 1
        guard !stopped else { return }
        if let action = health.issue(
          status: status, flags: flags, hasSample: sample != nil, first: frame == first,
          wasKey: wasKey, lowLatency: lowLatencyEnabled
        ) {
          return recover(action)
        }
        guard let sample else { return }
        do {
          try output(sample, refresh: refresh, time: timestamp, region: region)
          health.produced()
        } catch { recover(health.error("output-\(error)")) }
      }
    }
    if status != noErr {
      pending -= 1
      recover(health.error(String(status)))
    }
  }
  private func recover(_ action: EncoderHealth.Action) {
    switch action {
    case .skip: break
    case .retry(let key):
      dirty = true
      if key { force = true }
    case .rebuild:
      if let encoder { VTCompressionSessionInvalidate(encoder) }
      encoder = nil
      do { try prepare() } catch { return fail("encoder:\(encoderStatus)") }
      view()
      dirty = true
      force = true
    case .fail(let reason): fail(reason)
    }
  }
  private enum OutputError: Error {
    case parameters(OSStatus)
    case copy(OSStatus)
  }
  private func output(_ sample: CMSampleBuffer, refresh: Bool, time: Double, region: UInt32) throws
  {
    guard let format = sample.formatDescription, let data = sample.dataBuffer else {
      throw RemoteError.invalid
    }
    let info =
      (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
      as? [[CFString: Any]])?.first
    let key = (info?[kCMSampleAttachmentKey_NotSync] as? Bool) != true
    let token = info?[kVTSampleAttachmentKey_RequireLTRAcknowledgementToken] as? NSNumber
    var sets = [Data]()
    if key {
      var index = 0
      var count = 1
      while index < count {
        var pointer: UnsafePointer<UInt8>?
        var size = 0
        var len: Int32 = 0
        let rc =
          codec == "hevc"
          ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(
            format, parameterSetIndex: index, parameterSetPointerOut: &pointer,
            parameterSetSizeOut: &size, parameterSetCountOut: &count, nalUnitHeaderLengthOut: &len)
          : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format, parameterSetIndex: index, parameterSetPointerOut: &pointer,
            parameterSetSizeOut: &size, parameterSetCountOut: &count, nalUnitHeaderLengthOut: &len)
        guard rc == noErr else { throw OutputError.parameters(rc) }
        guard len == 4, count <= 256, let pointer else { throw RemoteError.invalid }
        sets.append(Data(bytes: pointer, count: size))
        index += 1
      }
    }
    var bytes = VideoParameters.prefix(sets)
    let offset = bytes.count
    let length = CMBlockBufferGetDataLength(data)
    guard length > 0 else { throw RemoteError.invalid }
    bytes.count += length
    let rc = bytes.withUnsafeMutableBytes { raw in
      CMBlockBufferCopyDataBytes(
        data, atOffset: 0, dataLength: length, destination: raw.baseAddress!.advanced(by: offset))
    }
    guard rc == noErr else { throw OutputError.copy(rc) }
    let flags: UInt8 = (key ? 1 : refresh ? 2 : 0) | (token != nil ? 4 : 0)
    let pieces = try VideoPiece.split(
      bytes, id: frame, flags: flags, capturedMs: UInt32(truncatingIfNeeded: UInt64(time * 1000)),
      cropId: region)
    tail = frame
    frame &+= 1
    repair.publish(pieces, token: token, now: now * 1000, elapsed: (now - time) * 1000)
  }
}
