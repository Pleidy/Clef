import XCTest

@testable import ClefRemoteKit

final class RemoteVectorsTests: XCTestCase {
  func testVectors() throws {
    let key = RemoteCrypto.derive(Data(0..<32), host: "host", id: "phone")
    let p = try RemoteCrypto(seed: Data(32..<64))
    let h = try RemoteCrypto(seed: Data(64..<96))
    let o = p.offer(host: "host", id: "phone")
    let (a, host) = try h.accept(o, auth: key)
    let phone = try p.finish(o, a, auth: key)
    XCTAssertThrowsError(try p.finish(p.offer(host: "other", id: "phone"), a, auth: key))
    let data = Data("hello".utf8)
    let id = Data(0..<16)
    let stream = try phone.seal(data)
    let udp = try host.datagram(data, session: 123)
    let frame = try RemoteFrame.frame(stream, established: true)
    let relay = try RemoteFrame.relay(udp, priority: 1, session: id)
    let piece = try VideoPiece.split(
      Data([0x65, 0x77]), id: 0x0102_0304, flags: 5, capturedMs: 0x1122_3344, cropId: 9)[0]
    XCTAssertEqual(
      piece.data, Data([1, 2, 3, 4, 0, 0, 0, 1, 5, 17, 34, 51, 68, 0, 0, 0, 9, 0x65, 0x77]))
    let vectors = [
      "video": piece.data, "nack": VideoFeedback.nack(7, [0, 3]).data,
      "ack": VideoFeedback.ack(11, 0x35).data, "lost": VideoFeedback.lost(5).data,
      "auth": key, "phoneEph": o.eph, "hostEph": a.eph, "proof": a.proof, "channel0": stream,
      "udp": udp, "frame": frame, "relay": relay,
    ].mapValues { $0.base64EncodedString() }
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
      "../../../../tests/remote-vectors/vectors.json"
    ).standardizedFileURL
    if ProcessInfo.processInfo.environment["WRITE_VECTORS"] == "1" {
      try JSONSerialization.data(withJSONObject: vectors, options: [.sortedKeys, .prettyPrinted])
        .write(to: file)
    }
    XCTAssertEqual(
      try JSONDecoder().decode([String: String].self, from: Data(contentsOf: file)), vectors)
    XCTAssertEqual(try RemoteFrame.length(frame.prefix(4), established: true), stream.count)
    XCTAssertThrowsError(try RemoteFrame.frame(Data(count: 1025), established: false))
    XCTAssertThrowsError(try RemoteFrame.frame(Data(count: 1_048_577), established: true))
    XCTAssertEqual(try RemoteFrame.split(relay).2, udp)
    let wrapped = try RemoteCrypto.relayHandshake(data, auth: key, session: id, open: false)
    XCTAssertEqual(
      try RemoteCrypto.relayHandshake(wrapped, auth: key, session: id, open: true), data)
    XCTAssertEqual(try host.open(stream), data)
    XCTAssertThrowsError(try host.open(stream))
    XCTAssertThrowsError(try phone.unpack(udp, session: 124))
    XCTAssertEqual(try phone.unpack(udp, session: 123), data)
    XCTAssertThrowsError(try phone.unpack(udp, session: 123))
    let batch = try (0...64).map { _ in try host.seal(data, lossy: true) }
    XCTAssertThrowsError(try phone.open(batch[64] + Data([1]), lossy: true))
    XCTAssertEqual(try phone.open(batch[64], lossy: true), data)
    XCTAssertEqual(try phone.open(batch[1], lossy: true), data)
    XCTAssertThrowsError(try phone.open(batch[0], lossy: true))
  }
  func testControlMessages() throws {
    let data = Data([0]) + Data(#"{"hello":{"features":["udp","future"],"newField":42}}"#.utf8)
    guard case .hello(let features) = try ToHost.decode(data) else { return XCTFail() }
    XCTAssertEqual(RemoteFeature.negotiate(features), ["udp"])
    let chord = RemoteChord("up", .control)
    guard case .chord(let decoded) = try ToHost.decode(ToHost.chord(value: chord).encoded()) else {
      return XCTFail()
    }
    XCTAssertEqual(decoded, chord)
    XCTAssertEqual(RemoteKeys.codes["up"], 126)
    XCTAssertEqual(RemoteKeys.codes["tab"], 48)
    XCTAssertThrowsError(try ToHost.decode(Data([0]) + Data(#"{"ping":{},"pong":{}}"#.utf8)))
  }
  func testPackets() throws {
    let p = RemotePointer.move(4, 5, absolute: false, seq: 1)
    XCTAssertEqual(try RemotePointer.decode(p.data), p)
    var prediction = Prediction()
    prediction.move(x: 4, y: 5, absolute: false, seq: 1, display: CGSize(width: 16, height: 20))
    prediction.align(try RemoteCursor(data: RemoteCursor(0.5, 0.25, 0).data))
    XCTAssertEqual(prediction.point, CGPoint(x: 0.75, y: 0.5))
    prediction.align(RemoteCursor(0.75, 0.5, 1))
    prediction.align(RemoteCursor(0.25, 0.25, 0))
    XCTAssertEqual(prediction.point, CGPoint(x: 0.75, y: 0.5))
    XCTAssertEqual(RemoteCursor(2, -1, 0).x, 1)
    XCTAssertThrowsError(try RemoteCursor(data: Data(repeating: 255, count: 12)))
    guard case .unknown = try ToHost.decode(Data([0]) + Data(#"{"future":{}}"#.utf8)) else {
      return XCTFail()
    }
  }
}
