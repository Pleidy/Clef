@preconcurrency import AVFoundation
import ClefRemoteKit
import Speech

final class RemoteDictation {
  var send: ((ToPhone) -> Void)?
  var type: ((String) -> Void)?
  private let format = AVAudioFormat(
    commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false)!
  private var epoch = 0, frames = 0
  private var task: Task<Void, Never>?
  private var legacy: SFSpeechRecognitionTask?
  private var recognizer: SFSpeechRecognizer?
  private var append: ((AVAudioPCMBuffer) -> Void)?
  private var finish: (() -> Void)?
  private var stopping = false
  func cancel() {
    epoch += 1
    finish?()
    finish = nil
    append = nil
    task?.cancel()
    task = nil
    legacy?.cancel()
    legacy = nil
    recognizer = nil
    stopping = false
  }
  func toggle(_ on: Bool) {
    if !on {
      guard !stopping else { return }
      guard let finish else {
        cancel()
        send?(.dictation(phase: "idle"))
        return
      }
      stopping = true
      append = nil
      finish()
      self.finish = nil
      send?(.dictation(phase: "finishing"))
      let n = epoch
      DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in self?.failed(n) }
      return
    }
    cancel()
    guard !RemotePrivacy.sensitive else {
      send?(.dictation(phase: "blocked"))
      return
    }
    let n = epoch
    send?(.dictation(phase: "preparing"))
    if #available(macOS 26.0, *), SpeechTranscriber.isAvailable {
      task = Task { @MainActor [weak self] in
        guard let self else { return }
        do { try await self.analyze(n) } catch {
          if self.epoch == n && self.append == nil && !self.stopping {
            self.fallback(n)
          } else {
            self.failed(n)
          }
        }
      }
    } else {
      fallback(n)
    }
  }
  func audio(_ data: Data) {
    guard data.count == 641, let append else { return }
    guard !RemotePrivacy.sensitive else {
      cancel()
      send?(.dictation(phase: "blocked"))
      return
    }
    guard let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 320),
      let samples = b.int16ChannelData?[0]
    else { return }
    b.frameLength = 320
    data.withUnsafeBytes { raw in _ = memcpy(samples, raw.baseAddress!.advanced(by: 1), 640) }
    frames += 1
    if frames % 5 == 0 {
      let sum = UnsafeBufferPointer(start: samples, count: 320).reduce(Float.zero) {
        $0 + pow(Float($1) / 32768, 2)
      }
      send?(.level(rms: sqrt(sum / 320)))
    }
    append(b)
  }
  private func failed(_ n: Int) {
    guard n == epoch else { return }
    cancel()
    send?(.dictation(phase: "unavailable"))
  }
  private func result(_ text: String, _ n: Int) {
    guard n == epoch else { return }
    cancel()
    guard !RemotePrivacy.sensitive, !text.isEmpty, text.utf8.count <= 65536 else {
      send?(.dictation(phase: "empty"))
      return
    }
    type?(text)
    send?(.typed(text: text))
    send?(.dictation(phase: "idle"))
  }
  private func fallback(_ n: Int) {
    guard n == epoch else { return }
    guard SFSpeechRecognizer.authorizationStatus() == .authorized,
      let r = SFSpeechRecognizer(locale: .current), r.supportsOnDeviceRecognition
    else { return failed(n) }
    recognizer = r
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.requiresOnDeviceRecognition = true
    req.shouldReportPartialResults = true
    append = { req.append($0) }
    finish = { req.endAudio() }
    legacy = r.recognitionTask(with: req) { [weak self] value, error in
      DispatchQueue.main.async {
        guard let self, self.epoch == n else { return }
        if let value {
          let text = value.bestTranscription.formattedString
          if value.isFinal {
            self.result(text, n)
          } else {
            self.send?(.live(committed: "", pending: text))
          }
        } else if error != nil {
          self.failed(n)
        }
      }
    }
    send?(.dictation(phase: "listening"))
  }
  @available(macOS 26.0, *)
  @MainActor private func analyze(_ n: Int) async throws {
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current) else {
      throw RemoteError.invalid
    }
    let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
    if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      try await install.downloadAndInstall()
    }
    try Task.checkCancellation()
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    guard
      let target = await SpeechAnalyzer.bestAvailableAudioFormat(
        compatibleWith: [transcriber], considering: format),
      let converter = AVAudioConverter(from: format, to: target)
    else { throw RemoteError.invalid }
    try await analyzer.prepareToAnalyze(in: target)
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream(
      bufferingPolicy: .bufferingNewest(500))
    try await analyzer.start(inputSequence: stream)
    guard epoch == n else {
      continuation.finish()
      await analyzer.cancelAndFinishNow()
      return
    }
    append = { [weak self] input in
      guard
        let out = AVAudioPCMBuffer(
          pcmFormat: target, frameCapacity: AVAudioFrameCount(target.sampleRate / 50) + 128)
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
      if status == .error {
        self?.failed(n)
      } else if out.frameLength > 0 {
        continuation.yield(AnalyzerInput(buffer: out))
      }
    }
    finish = { [weak self] in
      continuation.finish()
      Task { @MainActor in
        if self?.epoch != n {
          await analyzer.cancelAndFinishNow()
          return
        }
        do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch { self?.failed(n) }
      }
    }
    send?(.dictation(phase: "listening"))
    var committed = ""
    var pending = ""
    for try await part in transcriber.results {
      guard n == epoch else { return }
      let text = String(part.text.characters)
      if part.isFinal {
        committed += text
        pending = ""
      } else {
        pending = text
      }
      send?(.live(committed: committed, pending: pending))
    }
    result(committed + pending, n)
  }
}
