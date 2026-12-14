import ClefRemoteKit
import Foundation

final class RemoteScreenRepair {
  private var cache = VideoCache()
  private var tokens = [UInt32: NSNumber]()
  private(set) var confirmed = [NSNumber]()
  private var group = 0
  private let loss = Double(ProcessInfo.processInfo.environment["CLEF_REMOTE_TEST_LOSS"] ?? "") ?? 0
  private let stall =
    Double(ProcessInfo.processInfo.environment["CLEF_REMOTE_TEST_STALL"] ?? "") ?? 0
  private var burst = 0, stamp = 0.0
  private var sent = 0, dropped = 0, resent = 0
  private var samples = [Double]()
  var send: (([VideoPiece]) -> Void)?
  var refresh = false
  func expire(_ now: Double) { cache.expire(now) }
  func adapt(loss: Double, rtt: Double) { group = VideoFEC.group(loss: loss, rtt: rtt) }
  func publish(_ pieces: [VideoPiece], token: NSNumber?, now: Double, elapsed: Double) {
    guard let first = pieces.first else { return }
    cache.insert(pieces, now: now)
    if first.keyframe {
      confirmed = []
      tokens.removeAll()
    }
    if let token { tokens[first.frameId] = token }
    tokens = tokens.filter { first.frameId &- $0.key < 128 }
    var output = pieces
    if group > 0 { output += VideoFEC.parity(pieces, group: group) }
    if loss > 0 {
      output.removeAll { _ in
        if burst == 0 && Double.random(in: 0..<1) < loss / 2.5 { burst = Int.random(in: 2...3) }
        if burst > 0 {
          burst -= 1
          dropped += 1
          return true
        }
        return false
      }
    }
    sent += output.count
    if stall > 0 && now - stamp >= 3000 {
      stamp = now
      let delayed = output
      DispatchQueue.main.asyncAfter(deadline: .now() + min(stall == 1 ? 80 : stall, 500) / 1000) {
        [weak self] in self?.send?(delayed)
      }
    } else {
      send?(output)
    }
    samples.append(elapsed)
    if samples.count >= 120 {
      let sorted = samples.sorted()
      DispatchQueue.main.async { [sent, dropped, resent] in
        emit(
          "telemetry",
          [
            "captureToEncodeP50Ms": sorted[59], "captureToEncodeP95Ms": sorted[113], "sent": sent,
            "injectedLoss": dropped, "resent": resent,
          ])
      }
      samples.removeAll()
    }
  }
  func feedback(_ f: VideoFeedback, now: Double) {
    switch f {
    case .nack(let id, let indices):
      let out = cache.resend(id, indices, now: now)
      if out.isEmpty {
        refresh = true
      } else {
        resent += out.count
        send?(out)
      }
    case .ack(let latest, let bits):
      for offset in (0..<64).reversed() where bits & (1 << offset) != 0 {
        if let token = tokens.removeValue(forKey: latest &- UInt32(offset)) {
          confirmed.append(token)
        }
      }
      confirmed = Array(confirmed.suffix(4))
    case .lost: refresh = true
    }
  }
}
