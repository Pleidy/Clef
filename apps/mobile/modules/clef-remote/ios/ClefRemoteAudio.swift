@preconcurrency import AVFoundation
import ClefRemoteKit

private final class PCMStream {
  let converter: AVAudioConverter
  let target: AVAudioFormat
  private var bytes = Data()
  init?(_ source: AVAudioFormat) {
    guard source.channelCount > 0, source.sampleRate > 0,
      let target = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false),
      let converter = AVAudioConverter(from: source, to: target)
    else { return nil }
    self.converter = converter
    self.target = target
  }
  func feed(_ input: AVAudioPCMBuffer, emit: (Data, Float) -> Void) {
    guard
      let out = AVAudioPCMBuffer(
        pcmFormat: target,
        frameCapacity: AVAudioFrameCount(
          Double(input.frameLength) * 16000 / input.format.sampleRate) + 256)
    else { return }
    var supplied = false
    let status = converter.convert(to: out, error: nil) { _, state in
      if supplied {
        state.pointee = .noDataNow
        return nil
      }
      supplied = true
      state.pointee = .haveData
      return input
    }
    guard status != .error, let channel = out.int16ChannelData?[0] else { return }
    bytes.append(Data(bytes: channel, count: Int(out.frameLength) * 2))
    while bytes.count >= 640 {
      let packet = Data(bytes.prefix(640))
      bytes.removeFirst(640)
      let power = packet.withUnsafeBytes { raw in
        (0..<320).reduce(Float.zero) { s, i in
          let x = Float(raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768
          return s + x * x
        }
      }
      emit(Data([1]) + packet, sqrt(power / 320))
    }
  }
}
final class ClefRemoteAudio {
  private let engine = AVAudioEngine()
  private unowned let owner: ClefRemoteSession
  private var generation = 0, active = false, wanted = false, frames = 0
  init(_ owner: ClefRemoteSession) { self.owner = owner }
  func start() {
    guard owner.control, !wanted, !owner.locked else { return }
    wanted = true
    let token = generation
    owner.event?(["phase": "preparing", "caption": ""])
    AVAudioSession.sharedInstance().requestRecordPermission { [weak self] allowed in
      DispatchQueue.main.async {
        guard let self, self.generation == token else { return }
        guard allowed else {
          self.reset()
          self.owner.event?(["phase": "microphone"])
          return
        }
        self.owner.send(.dictation(on: true))
      }
    }
  }
  func phase(_ value: String) {
    if value == "listening" {
      guard wanted, !active else { return }
      do {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement)
        try session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)
        let node = engine.inputNode
        let format = node.outputFormat(forBus: 0)
        guard let stream = PCMStream(format) else { throw RemoteError.invalid }
        let token = generation
        node.installTap(
          onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 50), format: format
        ) { [weak self] buffer, _ in
          stream.feed(buffer) { data, rms in
            DispatchQueue.main.async {
              guard let self, self.active, self.generation == token else { return }
              self.owner.transmit(data)
              self.frames += 1
              if self.frames % 5 == 0 { self.owner.event?(["rms": rms]) }
            }
          }
        }
        active = true
        try engine.start()
      } catch {
        stop()
        owner.event?(["phase": "microphone"])
        return
      }
    } else if value != "preparing" && value != "finishing" {
      reset()
    }
    owner.event?(["phase": value])
  }
  func stop() {
    if wanted { owner.send(.dictation(on: false)) }
    reset()
  }
  func reset() {
    generation += 1
    if active {
      engine.stop()
      engine.inputNode.removeTap(onBus: 0)
    }
    if wanted {
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    wanted = false
    active = false
  }
}
