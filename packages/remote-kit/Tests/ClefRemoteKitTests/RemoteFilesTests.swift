import XCTest

@testable import ClefRemoteKit

final class RemoteFilesTests: XCTestCase {
  private var dir: URL!
  override func setUpWithError() throws {
    dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  }
  override func tearDownWithError() throws { try FileManager.default.removeItem(at: dir) }
  func testPieceAndBounds() throws {
    let piece = try FilePiece(0x0102_0304, 0x0506_0708_090a_0b0c, Data([42]))
    XCTAssertEqual(piece.data, Data([7] + Array(1...12) + [42]))
    let parsed = try FilePiece(data: piece.data)
    XCTAssertEqual(parsed.offset, piece.offset)
    XCTAssertEqual(parsed.bytes, piece.bytes)
    XCTAssertThrowsError(try FilePiece(data: Data([7])))
    XCTAssertThrowsError(try FilePiece(1, 0, Data(count: FilePiece.limit + 1)))
    for bad in [
      "../test", "/test", "folder/file", "..", "\\test", "a:b", ".hidden", "foo\u{0}bar", "",
    ] {
      XCTAssertThrowsError(try RemoteFile(id: 2, name: bad, size: 5))
    }
    XCTAssertThrowsError(try RemoteFile(id: 1, name: "big", size: 4 * 1024 * 1024 * 1024 + 1))
    XCTAssertThrowsError(
      try RemoteFile(id: 1, name: "pic", size: 20 * 1024 * 1024 + 1, kind: .clipboardImage))
    XCTAssertNil(RemoteClipboard.text(String(repeating: "a", count: 65537)).textValue)
  }
  func testWindowBackpressure() {
    for relay in [true, false] {
      let w = FileWindow(relay: relay)
      var sent: UInt64 = 0
      while true {
        let chunk = w.next(sent: sent, ack: 0, size: 10_000_000)
        if chunk == 0 { break }
        XCTAssertLessThanOrEqual(chunk, 192 * 1024)
        sent += UInt64(chunk)
      }
      XCTAssertEqual(sent, relay ? 512 * 1024 : 4 * 1024 * 1024)
      XCTAssertEqual(w.next(sent: sent, ack: 1234, size: 10_000_000), 1234)
    }
  }
  func testReassemblyCollisionAndCancel() throws {
    let file = try RemoteFile(id: 1, name: "résumé.txt", size: 4)
    let sink = try FileSink(file, folder: dir)
    XCTAssertThrowsError(try sink.write(FilePiece(1, 1, Data([2]))))
    try sink.write(FilePiece(1, 0, Data([1, 2])))
    XCTAssertThrowsError(try sink.finish())
    try sink.write(FilePiece(1, 2, Data([3, 4])))
    try Data([0]).write(to: dir.appendingPathComponent(file.name))
    let result = try sink.finish()
    XCTAssertEqual(result.lastPathComponent, "résumé (1).txt")
    XCTAssertEqual(try Data(contentsOf: result), Data([1, 2, 3, 4]))
    let cancelled = try FileSink(file, folder: dir)
    cancelled.cancel()
    XCTAssertFalse(FileManager.default.fileExists(atPath: cancelled.partial.path))
  }
  func testReconnectFromOffsetAndExpiry() throws {
    let rx = RemoteTransfers(folder: dir, phone: true)
    var offsets = [UInt64]()
    rx.send = { if case .resume(_, let n) = $0 { offsets.append(n) } }
    let f = try RemoteFile(id: 5, name: "part", size: 3)
    rx.attach(peer: "A", relay: false, now: 0)
    rx.accept(.offer(f))
    rx.receive(try FilePiece(5, 0, Data([9])).data)
    rx.detach(now: 5)
    rx.attach(peer: "A", relay: true, now: 3604)
    rx.accept(.offer(f))
    XCTAssertEqual(offsets, [0, 1])
    rx.detach(now: 3605)
    rx.attach(peer: "A", relay: true, now: 7205)
    rx.accept(.offer(f))
    XCTAssertEqual(offsets, [0, 1, 0])
    rx.receive(try FilePiece(5, 0, Data([9])).data)
    rx.detach()
    rx.attach(peer: "B", relay: true)
    rx.accept(.offer(f))
    XCTAssertEqual(offsets.last, 0)
    rx.cancel(5)
    XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: dir.path).isEmpty)
  }
  func testBidirectionalPauseResume() throws {
    let mac = RemoteTransfers(folder: dir.appendingPathComponent("mac"), phone: false)
    let phone = RemoteTransfers(folder: dir.appendingPathComponent("phone"), phone: true)
    let src = dir.appendingPathComponent("source")
    let data = Data(repeating: 42, count: 700000)
    try data.write(to: src)
    let done = expectation(description: "received")
    mac.send = { [weak phone] in phone?.accept($0) }
    phone.send = { [weak mac] in mac?.accept($0) }
    mac.binary = { [weak phone] in phone?.receive($0) }
    phone.progress = { _, _, state, _, url in
      if state == "done", let url {
        XCTAssertEqual(try? Data(contentsOf: url), data)
        done.fulfill()
      }
    }
    phone.attach(peer: "computer", relay: true)
    mac.attach(peer: "device", relay: true)
    let m = try mac.enqueue(src)
    mac.pause(m.id)
    mac.resume(m.id)
    wait(for: [done], timeout: 3)
  }
  func testReceiverPauseDoesNotRewindInflightData() throws {
    let sender = RemoteTransfers(folder: dir, phone: true)
    let src = dir.appendingPathComponent("upload")
    let bytes = Data(repeating: 1, count: 2 * FilePiece.limit)
    try bytes.write(to: src)
    sender.attach(peer: "mac", relay: true)
    let meta = try sender.enqueue(src)
    let done = expectation(description: "no duplicates")
    var offsets = [UInt64]()
    sender.binary = { data in
      guard let piece = try? FilePiece(data: data) else { return XCTFail() }
      offsets.append(piece.offset)
      if offsets.count == 1 {
        sender.accept(.pause(meta.id))
        sender.accept(.resume(meta.id, 0))
      } else {
        XCTAssertEqual(offsets, [0, UInt64(FilePiece.limit)])
        sender.accept(.complete(meta.id))
        done.fulfill()
      }
    }
    sender.accept(.resume(meta.id, 0))
    wait(for: [done], timeout: 2)
  }
  func testNetworkChangeRequiresConsent() throws {
    let rx = RemoteTransfers(folder: dir, phone: true)
    var cellular = false
    rx.confirm = { _ in cellular }
    var confirmed = false
    rx.progress = { _, _, state, _, _ in if state == "confirm" { confirmed = true } }
    var offsets = [UInt64]()
    rx.send = { if case .resume(_, let offset) = $0 { offsets.append(offset) } }
    let file = try RemoteFile(id: 12, name: "resume", size: 4)
    rx.attach(peer: "A", relay: false)
    rx.accept(.offer(file))
    rx.receive(try FilePiece(12, 0, Data([1])).data)
    rx.detach()
    cellular = true
    rx.attach(peer: "A", relay: true)
    rx.accept(.offer(file))
    XCTAssertTrue(confirmed)
    rx.receive(try FilePiece(12, 1, Data([2])).data)
    rx.resume(12)
    XCTAssertEqual(offsets, [0, 1])
    rx.cancel(12)
  }
  func testRetryPolicyAndRelayAuth() throws {
    var policy = RemoteReconnect()
    XCTAssertEqual((0..<6).map { _ in policy.retry() }, [0.4, 0.8, 1.5, 3, 5, 5])
    policy.connected()
    XCTAssertEqual(policy.retry(), 0.4)
    XCTAssertFalse(policy.changed(cellular: false))
    XCTAssertTrue(policy.changed(cellular: true))
    policy.suspend(1)
    XCTAssertEqual(policy.resume(10, live: true, relay: true), .probe(1.2))
    policy.suspend(1)
    XCTAssertEqual(policy.resume(11, live: true, relay: true), .probe(0.8))
    policy.suspend(1)
    XCTAssertEqual(policy.resume(11, live: true, relay: false), .race)
    XCTAssertNil(RelayConfig(address: "ws://example.org/clef", roomId: "r").url)
    XCTAssertEqual(
      RelayConfig(address: "wss://example.org/clef", roomId: "r").url?.path, "/clef-remote")
    let key = String(repeating: "11", count: 32)
    let credential = RelayCredential(
      deploymentId: "d", roomId: "r", deviceId: "p", generation: 1, expiresAt: 100, ticket: key,
      deviceKey: key)
    let auth = try credential.response(nonce: "nonce", now: 99)
    XCTAssertEqual(
      auth["proof"] as? String, "31aec9b73678860b4821c9b2d06122ec408442dd39f664679930f668881ff674")
    let renewal = try credential.response(nonce: "nonce", now: 100)
    XCTAssertEqual(renewal["type"] as? String, "renew")
    XCTAssertNil(renewal["expiresAt"])
  }
}
