import XCTest

@testable import ClefRemoteKit

final class VideoRepairTests: XCTestCase {
  private func split(_ payload: Data, id: UInt32 = 1, flags: UInt8 = 0) throws -> [VideoPiece] {
    try VideoPiece.split(payload, id: id, flags: flags, capturedMs: 100, cropId: 7)
  }
  func testParameterSetsWithDelimitersAndMetadata() throws {
    for hevc in [true, false] {
      var params = VideoParameters()
      func unit(_ kind: Int, _ id: Int = 1) -> Data {
        Data([UInt8(hevc ? kind << 1 : kind), UInt8(id)])
      }
      let sets =
        hevc
        ? [unit(32), unit(33), unit(33, 2), unit(34), unit(34, 2)]
        : [unit(7), unit(7, 2), unit(8), unit(8, 2)]
      let picture = VideoParameters.prefix([unit(hevc ? 39 : 6), unit(hevc ? 19 : 5)])
      let input = VideoParameters.prefix([unit(hevc ? 35 : 9)] + sets + [sets.last!]) + picture
      XCTAssertEqual(try params.extract(input, hevc: hevc), picture)
      XCTAssertEqual(params.sets, sets)
      XCTAssertEqual(try params.extract(picture, hevc: hevc), picture)
      XCTAssertThrowsError(try params.extract(Data(input.dropLast()), hevc: hevc))
    }
  }
  func testInterleavedFEC() throws {
    XCTAssertEqual(VideoFEC.group(loss: 0.06, rtt: 29), 0)
    XCTAssertEqual(VideoFEC.group(loss: 0.06, rtt: 30), 4)
    XCTAssertEqual(VideoFEC.group(loss: 0.02, rtt: 30), 8)
    XCTAssertEqual(VideoFEC.group(loss: 0.003, rtt: 30), 16)
    let original = Data((0..<(VideoPiece.chunk * 20 + 13)).map { UInt8(truncatingIfNeeded: $0) })
    let pieces = try split(original, flags: 5)
    let parity = VideoFEC.parity(pieces, group: 4)
    XCTAssertEqual(parity.count, 6)
    let rx = VideoReceiver()
    for p in (pieces + parity).reversed() where !(18...20).contains(p.index) {
      XCTAssertLessThanOrEqual(p.data.count, 1197)
      rx.ingest(try VideoPiece(data: p.data), now: 0)
    }
    let frames = rx.poll(now: 0, rtt: 60) { _ in XCTFail() }
    XCTAssertEqual(rx.recovered, 3)
    XCTAssertEqual(frames.first?.bytes, original)
    XCTAssertEqual(frames.first?.header.cropId, 7)
  }
  func testBurstLoopback() throws {
    var cache = VideoCache()
    let rx = VideoReceiver()
    var timings = [Double]()
    var presented = [Double]()
    var dropped = 0
    var restored = 0
    // 100 frames x 20 fragments. Four two-packet and four three-packet bursts.
    for i in 1...100 {
      let t = Double(i) * 16.67
      let original = Data(repeating: UInt8(i), count: 20 * VideoPiece.chunk)
      let parts = try split(original, id: UInt32(i))
      cache.insert(parts, now: t)
      let missing = (i % 12 == 0) ? (i % 24 == 0 ? 2 : 3) : 0
      dropped += missing
      for part in parts where !(6..<(6 + missing)).contains(part.index) {
        rx.ingest(try VideoPiece(data: part.data), now: t)
      }
      var repair = [VideoPiece]()
      var frames = [VideoFrame]()
      var retryAt = Double.infinity
      // Drive an explicit logical clock. Each feedback leg takes 4 ms.
      for tick in stride(from: 4, through: 200, by: 4) {
        let time = t + Double(tick)
        if time >= retryAt {
          for part in repair { rx.ingest(part, now: time) }
          restored += repair.count
          retryAt = .infinity
        }
        frames = rx.poll(now: time, rtt: 8) { feedback in
          guard case .nack(let id, let list) = feedback, !list.isEmpty else {
            return XCTFail("Unexpected whole-frame recovery or LOST")
          }
          repair = cache.resend(id, list, now: time + 4)
          retryAt = time + 8
        }
        if !frames.isEmpty {
          timings.append(Double(tick))
          presented.append(time)
          break
        }
      }
      XCTAssertEqual(frames.map(\.bytes), [original])
    }
    guard presented.count == 100 else { return XCTFail("Incomplete loopback") }
    let fps = 99000 / (presented[99] - presented[0])
    let longest = zip(presented.dropFirst(), presented).map { $0 - $1 }.max()!
    XCTAssertGreaterThanOrEqual(fps, 55)
    XCTAssertLessThan(longest, 200)
    print("Logical reassembly rate \(fps) fps, longest gap \(longest) ms")
    let sorted = timings.sorted()
    print(
      "Simulated 8 ms RTT, 1% burst loss: reassembly p50 \(sorted[49]) ms p95 \(sorted[94]) ms, recovered \(restored)/\(dropped)"
    )
    XCTAssertEqual(dropped, 20)
    XCTAssertEqual(restored, dropped)
    XCTAssertEqual(rx.lost, 0)
  }
  func testDeadlineLOSTAndLTR() throws {
    var ack = VideoACK()
    ack.decoded(1)
    ack.decoded(3)
    ack.decoded(2)
    XCTAssertEqual(ack.feedback, .ack(3, 7))
    for f in [ack.feedback, .nack(2, [0, 5]), .lost(2)] {
      XCTAssertEqual(try VideoFeedback(data: f.data), f)
    }
    let rx = VideoReceiver(first: 2)
    let bytes = Data([1, 2, 3])
    rx.ingest(try split(bytes, id: 3)[0], now: 0)
    var log = [VideoFeedback]()
    for t in [4, 8, 18, 19, 33, 34, 48, 49, 50] {
      XCTAssertTrue(rx.poll(now: Double(t), rtt: 10) { log.append($0) }.isEmpty)
    }
    XCTAssertEqual(log, [.nack(2, []), .nack(2, []), .nack(2, []), .nack(2, []), .lost(2)])
    rx.ingest(try split(bytes, id: 4)[0], now: 51)
    rx.ingest(try split(bytes, id: 5, flags: 2)[0], now: 52)
    XCTAssertEqual(rx.poll(now: 53, rtt: 10) { _ in XCTFail() }.map { $0.header.frameId }, [5])
    var params = VideoParameters()
    for codec in [false, true] {
      let sets = codec ? [Data([64]), Data([66]), Data([68])] : [Data([7]), Data([8])]
      let nal = VideoParameters.prefix([Data([2, 3])])
      XCTAssertEqual(try params.extract(VideoParameters.prefix(sets) + nal, hevc: codec), nal)
      XCTAssertEqual(try params.extract(nal, hevc: codec), nal)
      XCTAssertEqual(params.sets, sets)
    }
  }
  func testSilentTailAndOngoingFrame() throws {
    let rx = VideoReceiver()
    let parts = try split(Data(repeating: 1, count: VideoPiece.chunk * 3))
    rx.ingest(parts[0], now: 0)
    rx.ingest(parts[1], now: 3)
    XCTAssertTrue(rx.poll(now: 5, rtt: 12) { _ in XCTFail() }.isEmpty)
    rx.ingest(parts[2], now: 6)
    XCTAssertEqual(rx.poll(now: 6, rtt: 12) { _ in XCTFail() }.count, 1)
    rx.noteTail(1, now: 10)
    rx.noteTail(2, now: 36)
    var feedback = [VideoFeedback]()
    XCTAssertTrue(rx.poll(now: 40, rtt: 12) { feedback.append($0) }.isEmpty)
    XCTAssertEqual(feedback, [.nack(2, [])])
    rx.ingest(try split(Data([9]), id: 2)[0], now: 52)
    XCTAssertEqual(rx.poll(now: 52, rtt: 12) { _ in XCTFail() }.first?.bytes, Data([9]))
  }
  func testBoundsAndExpiry() throws {
    var cache = VideoCache()
    let payload = Data(repeating: 9, count: 1024 * 1024)
    for i in 1...7 { cache.insert(try split(payload, id: UInt32(i)), now: 0) }
    XCTAssertLessThanOrEqual(cache.size, 6 * 1024 * 1024)
    XCTAssertTrue(cache.resend(1, [], now: 999).isEmpty)
    XCTAssertEqual(cache.resend(7, [2], now: 999).count, 1)
    XCTAssertTrue(cache.resend(7, [], now: 1000).isEmpty)
    XCTAssertThrowsError(try VideoPiece(data: Data(count: 17)))
    XCTAssertThrowsError(try VideoPiece(data: Data(count: 1198)))
  }
  func testRateControlAndStillness() {
    var wifi = RemoteBitrate(route: .wifi, native: 3024, fps: 120, quality: "auto")
    XCTAssertEqual(wifi.width, 1800)
    XCTAssertEqual(wifi.bps, 2_000_000)
    XCTAssertEqual(wifi.fps(idle: true), 5)
    wifi.report(loss: 0, rtt: 30, rxBps: 2_000_000, backlog: false, now: 0)
    XCTAssertGreaterThan(wifi.bps, 2_000_000)
    wifi.report(loss: 0, rtt: 90, rxBps: 2_000_000, backlog: false, now: 1)
    XCTAssertLessThan(wifi.bps, 2_000_000)
    for t in 2...30 {
      wifi.report(loss: 0, rtt: 35, rxBps: 4_000_000, backlog: false, now: Double(t))
    }
    XCTAssertEqual(wifi.bps, 3_600_000)
    wifi.report(loss: 0, rtt: 30, rxBps: 4_000_000, backlog: false, now: 32)
    XCTAssertGreaterThan(wifi.bps, 3_600_000)
    for t in 33...40 {
      wifi.report(loss: 0.1, rtt: 30, rxBps: 100_000, backlog: true, now: Double(t))
    }
    XCTAssertGreaterThanOrEqual(wifi.bps / wifi.fps(idle: false), 30000)
    for (route, quality, width, cap, fps) in [
      (RemoteRoute.lan, "high", 3024, 20_000_000, 120), (.cellular, "auto", 1440, 2_000_000, 24),
      (.wifi, "saver", 1280, 1_000_000, 15),
    ] {
      let rate = RemoteBitrate(route: route, native: 3024, fps: 120, quality: quality)
      XCTAssertEqual(rate.width, width)
      XCTAssertEqual(rate.ceiling, cap)
      XCTAssertEqual(rate.fps(idle: false), fps)
    }
    var still = StillRefinement()
    still.motion(0)
    XCTAssertEqual([0.1, 0.2, 0.5, 1, 1.5, 3].compactMap { still.next($0) }, [31, 28, 25, 22])
    still.motion(4)
    XCTAssertNil(still.next(4.1))
  }
  func testDisplayFollow() {
    let a = RemoteDisplay(
      id: 1, name: "left", frame: CGRect(x: -900, y: 0, width: 900, height: 600), scale: 2,
      isMain: true)
    let b = RemoteDisplay(
      id: 2, name: "right", frame: CGRect(x: 0, y: 0, width: 800, height: 800), scale: 1,
      isMain: false)
    var model = DisplayTopology()
    model.replace([a, b])
    XCTAssertFalse(model.follow(CGPoint(x: 2, y: 100), now: 0))
    XCTAssertTrue(model.follow(CGPoint(x: 2, y: 100), now: 0.15))
    XCTAssertTrue(model.follow(CGPoint(x: -21, y: 100), now: 0.16))
    model.pin(1)
    XCTAssertFalse(model.follow(CGPoint(x: 300, y: 100), now: 4))
    XCTAssertEqual(a.cursor(CGPoint(x: -450, y: 50), seq: 3).x, 0.5)
    XCTAssertEqual(a.point(0.5, 0.5), CGPoint(x: -450, y: 300))
    model.replace([b])
    XCTAssertNil(model.pinned)
    XCTAssertEqual(model.selected, b)
  }
}
