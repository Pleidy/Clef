@preconcurrency import AVFoundation
import Speech
import UIKit

// One instance per recording. All state changes run on the main queue.
// Only text and level events cross the bridge, never audio buffers.
final class ChatDictation {
  let id: String
  private let emit: (String, [String: Any]) -> Void
  private let locale = Locale(identifier: "zh-CN")
  private var closed = false
  private var finishing = false
  private var text = ""
  private var engine: AVAudioEngine?
  private var observers: [NSObjectProtocol] = []
  private var task: Task<Void, Never>?
  private var recognition: SFSpeechRecognitionTask?
  private var recognizer: SFSpeechRecognizer?
  private var endInput: (() -> Void)?
  private var abort: (() -> Void)?

  init(id: String, emit: @escaping (String, [String: Any]) -> Void) {
    self.id = id
    self.emit = emit
  }

  func start() {
    AVAudioSession.sharedInstance().requestRecordPermission { [weak self] allowed in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        guard allowed else { return self.complete("microphone") }
        self.task = Task { @MainActor in
          if #available(iOS 26, *), SpeechTranscriber.isAvailable {
            do {
              if try await self.analyze() { return }
            } catch {
              if self.endInput != nil { return self.complete("failed") }
              self.stopAudio()
            }
          }
          if !self.closed { self.legacy() }
        }
      }
    }
  }

  private func update(_ value: String) {
    guard !closed, !value.isEmpty, value != text else { return }
    text = value
    emit("chatSpeech", ["id": id, "phase": "partial", "text": text])
  }

  func finish() {
    guard !closed, !finishing, let endInput else { return }
    finishing = true
    stopAudio()
    endInput()
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      self?.complete("interrupted")
    }
  }

  func interrupt() { complete("interrupted") }

  private func complete(_ phase: String) {
    guard !closed else { return }
    let result = text
    cancel()
    emit("chatSpeech", ["id": id, "phase": phase, "text": result])
  }

  func cancel() {
    guard !closed else { return }
    closed = true
    stopAudio()
    abort?()
    abort = nil
    endInput = nil
    task?.cancel()
    task = nil
    recognition?.cancel()
    recognition = nil
    recognizer = nil
    text = ""
  }

  private func stopAudio() {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    guard let engine else { return }
    self.engine = nil
    engine.stop()
    engine.inputNode.removeTap(onBus: 0)
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  private enum Failure: Error { case unavailable }

  private func record(_ append: @escaping (AVAudioPCMBuffer) -> Void) throws {
    guard !closed, UIApplication.shared.applicationState != .background else {
      return interrupt()
    }
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .measurement, options: [.allowBluetoothHFP])
    try session.setActive(true)
    let engine = AVAudioEngine()
    let node = engine.inputNode
    let format = node.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      throw Failure.unavailable
    }
    self.engine = engine
    let interruption = NotificationCenter.default.addObserver(
      forName: AVAudioSession.interruptionNotification, object: session, queue: .main
    ) { [weak self] notification in
      if notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
        self?.interrupt()
      }
    }
    // Do not silently switch to the phone mic when a headset disconnects.
    let route = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification, object: session, queue: .main
    ) { [weak self] notification in
      if notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
        self?.interrupt()
      }
    }
    observers = [interruption, route]
    var last = 0.0
    node.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
      append(buffer)
      let now = ProcessInfo.processInfo.systemUptime
      guard now - last >= 0.08, let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
      last = now
      let count = Int(buffer.frameLength)
      let sum = UnsafeBufferPointer(start: samples, count: count).reduce(Float.zero) { $0 + $1 * $1 }
      let rms = sqrt(sum / Float(count))
      DispatchQueue.main.async {
        guard let self, self.engine != nil else { return }
        self.emit("chatLevel", ["id": self.id, "rms": rms])
      }
    }
    try engine.start()
    emit("chatSpeech", ["id": id, "phase": "listening"])
  }

  private func legacy() {
    guard let service = SFSpeechRecognizer(locale: locale), service.supportsOnDeviceRecognition
    else { return complete("unavailable") }
    recognizer = service
    SFSpeechRecognizer.requestAuthorization { [weak self] status in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        guard status == .authorized else { return self.complete("permission") }
        guard service.supportsOnDeviceRecognition else { return self.complete("unavailable") }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        self.endInput = { request.endAudio() }
        self.recognition = service.recognitionTask(with: request) { [weak self] result, error in
          DispatchQueue.main.async {
            guard let self, !self.closed else { return }
            if let result {
              self.update(result.bestTranscription.formattedString)
              if result.isFinal { return self.complete("done") }
            }
            if error != nil { self.complete(self.finishing ? "done" : "failed") }
          }
        }
        do { try self.record { request.append($0) } }
        catch { self.complete("failed") }
      }
    }
  }

  // Use the installed system model when available. No implicit model download.
  @available(iOS 26, *)
  @MainActor private func analyze() async throws -> Bool {
    guard let language = await SpeechTranscriber.supportedLocale(equivalentTo: locale),
      await SpeechTranscriber.installedLocales.contains(language)
    else { return false }
    let transcriber = SpeechTranscriber(locale: language, preset: .progressiveTranscription)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
    else { return false }
    try await analyzer.prepareToAnalyze(in: format)
    try Task.checkCancellation()
    let (stream, input) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingNewest(128))
    try await analyzer.start(inputSequence: stream)
    guard !closed else {
      input.finish()
      await analyzer.cancelAndFinishNow()
      return true
    }
    abort = {
      input.finish()
      Task { await analyzer.cancelAndFinishNow() }
    }
    endInput = { [weak self] in
      input.finish()
      Task { @MainActor in
        do { try await analyzer.finalizeAndFinishThroughEndOfInput() }
        catch { self?.interrupt() }
      }
    }
    var converter: AVAudioConverter?
    try record { [weak self] buffer in
      if converter?.inputFormat != buffer.format {
        converter = AVAudioConverter(from: buffer.format, to: format)
      }
      let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 128
      guard let converter, let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else {
        DispatchQueue.main.async { self?.complete("failed") }
        return
      }
      var supplied = false
      let status = converter.convert(to: output, error: nil) { _, state in
        if supplied {
          state.pointee = .noDataNow
          return nil
        }
        supplied = true
        state.pointee = .haveData
        return buffer
      }
      if status == .error {
        DispatchQueue.main.async { self?.complete("failed") }
      } else if output.frameLength > 0 {
        input.yield(AnalyzerInput(buffer: output))
      }
    }
    var confirmed = ""
    for try await part in transcriber.results {
      guard !closed else { break }
      let value = String(part.text.characters)
      if part.isFinal { confirmed += value }
      update(part.isFinal ? confirmed : confirmed + value)
    }
    complete("done")
    return true
  }
}
