import ClefRemoteKit
import VideoToolbox
import XCTest

@testable import RemoteHost

final class RemoteScreenTests: XCTestCase {
  func testDropIsNotAnEncoderError() {
    var health = EncoderHealth()
    for _ in 0..<10 {
      for (flags, sample) in [(VTEncodeInfoFlags.frameDropped, true), ([], false)] {
        XCTAssertEqual(
          health.issue(
            status: noErr, flags: flags, hasSample: sample,
            first: false, wasKey: false, lowLatency: true), .skip)
      }
    }
    XCTAssertEqual(
      health.issue(
        status: noErr, flags: .frameDropped, hasSample: false,
        first: false, wasKey: true, lowLatency: true), .retry(key: true))
    XCTAssertEqual(health.failures, 0)
    XCTAssertEqual(health.droppedFirst, 0)
    for i in 1...3 {
      XCTAssertEqual(
        health.issue(
          status: -12911, flags: .frameDropped, hasSample: false,
          first: false, wasKey: false, lowLatency: true),
        i == 3 ? .fail("encoder:-12911") : .retry(key: true))
    }
  }

  func testFirstFrameFallbackOnlyOnce() {
    var health = EncoderHealth()
    func drop(_ low: Bool) -> EncoderHealth.Action? {
      health.issue(
        status: noErr, flags: .frameDropped, hasSample: false,
        first: true, wasKey: true, lowLatency: low)
    }
    XCTAssertEqual(drop(true), .retry(key: true))
    XCTAssertEqual(drop(true), .retry(key: true))
    XCTAssertEqual(drop(true), .rebuild)
    XCTAssertFalse(health.allowLowLatency)
    XCTAssertEqual(health.droppedFirst, 0)
    XCTAssertEqual(drop(false), .retry(key: true))
    XCTAssertEqual(drop(false), .retry(key: true))
    XCTAssertEqual(drop(false), .fail("encoder:first-frame-dropped"))
    XCTAssertEqual(health.failures, 0)
    _ = health.error("output-invalid")
    _ = drop(false)
    health.produced()
    XCTAssertEqual(health.failures, 0)
    XCTAssertEqual(health.droppedFirst, 0)
  }

  func testDisplayLimit() {
    for (hz, expected): (Double?, Int) in [(nil, 60), (0, 60), (24, 30), (59.94, 60), (144, 120)] {
      let fps = RemoteScreen.displayFPS(hz)
      XCTAssertEqual(fps, expected)
      XCTAssertEqual(
        RemoteBitrate(route: .lan, native: 2880, fps: fps, quality: "auto").maximumFPS,
        expected)
    }
  }

  // Exercise native-size direct encoding, VT callbacks and packetization without touching TCC.
  func testComplexTextureEncoding() throws {
    let display = RemoteDisplay(
      id: CGMainDisplayID(), name: "Test",
      frame: CGRect(x: 0, y: 0, width: 2880, height: 1800), scale: 1, isMain: true)
    for codec in ["h264", "hevc"] {
      var failures = [String]()
      var frames = [UInt32]()
      let screen = RemoteScreen(
        display: display,
        request: ScreenRequest(codecs: [codec], route: .lan, fps: 120), quality: "auto", first: 17,
        notice: { if case .screenFailed(let reason) = $0 { failures.append(reason) } },
        video: { pieces in
          guard let piece = pieces.first else { return }
          if frames.isEmpty { XCTAssertTrue(piece.keyframe) }
          frames.append(piece.frameId)
        })
      defer {
        screen.stop()
        screen.queue.sync {}
      }
      XCTAssertTrue(screen.queue.sync { screen.configureVideo() })
      for i in 0..<75 {
        var source: CVPixelBuffer?
        let attrs = [kCVPixelBufferIOSurfacePropertiesKey: [:] as NSDictionary]
        XCTAssertEqual(
          CVPixelBufferCreate(
            nil, 2880, 1800, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            attrs as CFDictionary, &source), kCVReturnSuccess)
        let pixel = try XCTUnwrap(source)
        CVPixelBufferLockBaseAddress(pixel, [])
        for plane in 0..<2 {
          let ptr = CVPixelBufferGetBaseAddressOfPlane(pixel, plane)!
          let n =
            CVPixelBufferGetBytesPerRowOfPlane(pixel, plane)
            * CVPixelBufferGetHeightOfPlane(pixel, plane)
          if i < 45 { arc4random_buf(ptr, n) } else { memset(ptr, plane == 0 ? Int32(i) : 128, n) }
        }
        CVPixelBufferUnlockBaseAddress(pixel, [])
        screen.queue.sync {
          // The first complete frame must be accepted even if the dirty list is empty.
          screen.receive(pixel, dirtyRects: i == 0 ? [] : [display.frame])
        }
        Thread.sleep(forTimeInterval: 1.0 / 60)
      }
      let deadline = Date().addingTimeInterval(2)
      while screen.queue.sync(execute: { screen.pending > 0 }), Date() < deadline {
        Thread.sleep(forTimeInterval: 0.005)
      }
      screen.queue.sync {
        XCTAssertEqual(screen.pending, 0)
        XCTAssertGreaterThanOrEqual(screen.submitted, 60)
        XCTAssertEqual(frames.count + screen.health.drops, screen.submitted)
        XCTAssertLessThanOrEqual(screen.health.drops, 1)
        print(
          codec, "submitted:", screen.submitted, "frames:", frames.count, "VT drops:",
          screen.health.drops,
          "fallback:", !screen.health.allowLowLatency)
        XCTAssertTrue(failures.isEmpty, failures.joined(separator: ", "))
        XCTAssertGreaterThan(frames.count, 2)
        XCTAssertEqual(frames, frames.indices.map { UInt32(17 + $0) })
      }
    }
  }
}
