import AVFoundation
import ClefRemoteKit
import VideoToolbox

// One serial decoder per screen generation. Synchronous VT decode on this
// queue keeps ACKs ordered without ever waiting on the UI thread.
final class ClefRemoteDecoder {
  private let queue = DispatchQueue(label: "clef.decode", qos: .userInteractive)
  private let hevc: Bool
  private var parameters = VideoParameters()
  private var decoder: VTDecompressionSession?
  private var format: CMVideoFormatDescription?
  private var failures = 0
  private var status: OSStatus = 0
  private var waiting = true
  private var healthy = 0
  private let output: (VideoPiece, CMSampleBuffer) -> Void
  private let failed: (Bool, OSStatus) -> Void
  init(
    hevc: Bool, output: @escaping (VideoPiece, CMSampleBuffer) -> Void,
    failed: @escaping (Bool, OSStatus) -> Void
  ) {
    self.hevc = hevc
    self.output = output
    self.failed = failed
  }
  deinit { if let decoder { VTDecompressionSessionInvalidate(decoder) } }
  private func configure() throws {
    if let decoder { VTDecompressionSessionInvalidate(decoder) }
    format = nil
    decoder = nil
    let sets = parameters.sets.map { $0 as NSData }
    let pointers = sets.map { $0.bytes.assumingMemoryBound(to: UInt8.self) }
    let lengths = sets.map(\.length)
    let rc = withExtendedLifetime(sets) {
      hevc
        ? CMVideoFormatDescriptionCreateFromHEVCParameterSets(
          allocator: nil, parameterSetCount: sets.count, parameterSetPointers: pointers,
          parameterSetSizes: lengths, nalUnitHeaderLength: 4, extensions: nil,
          formatDescriptionOut: &format)
        : CMVideoFormatDescriptionCreateFromH264ParameterSets(
          allocator: nil, parameterSetCount: sets.count, parameterSetPointers: pointers,
          parameterSetSizes: lengths, nalUnitHeaderLength: 4, formatDescriptionOut: &format)
    }
    status = rc
    guard rc == noErr, let format else { throw RemoteError.invalid }
    guard VTIsHardwareDecodeSupported(hevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264) else {
      throw RemoteError.invalid
    }
    var spec: CFDictionary?
    if #available(iOS 17.0, *) {
      spec =
        [kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder: true] as CFDictionary
    }
    let attributes: [CFString: Any] = [
      kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
      kCVPixelBufferIOSurfacePropertiesKey: [:] as NSDictionary,
      kCVPixelBufferMetalCompatibilityKey: true,
    ]
    status = VTDecompressionSessionCreate(
      allocator: nil, formatDescription: format, decoderSpecification: spec,
      imageBufferAttributes: attributes as CFDictionary, outputCallback: nil,
      decompressionSessionOut: &decoder)
    guard status == noErr, let decoder
    else { throw RemoteError.invalid }
    VTSessionSetProperty(decoder, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)
  }
  func submit(_ frame: VideoFrame) {
    queue.async { [weak self] in
      guard let self, self.failures < 4, !self.waiting || frame.header.keyframe else { return }
      do {
        status = 0
        let previous = parameters.sets
        let bytes = try parameters.extract(frame.bytes, hevc: hevc)
        if decoder == nil || parameters.sets != previous { try configure() }
        guard let decoder, let format else { throw RemoteError.invalid }
        var block: CMBlockBuffer?
        var sample: CMSampleBuffer?
        let n = bytes.count
        guard
          CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: n, blockAllocator: nil,
            customBlockSource: nil, offsetToData: 0, dataLength: n, flags: 0, blockBufferOut: &block
          ) == noErr, let block,
          bytes.withUnsafeBytes({
            CMBlockBufferReplaceDataBytes(
              with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: n)
          }) == noErr,
          CMSampleBufferCreateReady(
            allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1,
            sampleTimingEntryCount: 0, sampleTimingArray: nil, sampleSizeEntryCount: 1,
            sampleSizeArray: [n], sampleBufferOut: &sample) == noErr, let sample
        else { throw RemoteError.invalid }
        var decoded: CVImageBuffer?
        var callbackStatus: OSStatus = 0
        let rc = VTDecompressionSessionDecodeFrame(
          decoder, sampleBuffer: sample, flags: [], infoFlagsOut: nil
        ) { status, _, image, _, _ in
          callbackStatus = status
          if status == noErr { decoded = image }
        }
        // Keep the wait off the main thread, even on decoders that defer output.
        let wait = VTDecompressionSessionWaitForAsynchronousFrames(decoder)
        status = rc != noErr ? rc : (wait != noErr ? wait : callbackStatus)
        var description: CMVideoFormatDescription?
        var ready: CMSampleBuffer?
        var timing = CMSampleTimingInfo(
          duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
          decodeTimeStamp: .invalid)
        guard status == noErr, let decoded,
          CMVideoFormatDescriptionCreateForImageBuffer(
            allocator: nil, imageBuffer: decoded, formatDescriptionOut: &description) == noErr,
          let description,
          CMSampleBufferCreateReadyWithImageBuffer(
            allocator: nil, imageBuffer: decoded, formatDescription: description,
            sampleTiming: &timing, sampleBufferOut: &ready) == noErr, let ready
        else { throw RemoteError.invalid }
        guard
          let attachments = CMSampleBufferGetSampleAttachmentsArray(ready, createIfNecessary: true),
          CFArrayGetCount(attachments) > 0
        else { throw RemoteError.invalid }
        let first = unsafeBitCast(
          CFArrayGetValueAtIndex(attachments, 0), to: NSMutableDictionary.self)
        first[kCMSampleAttachmentKey_DisplayImmediately] = true
        waiting = false
        healthy += 1
        if healthy >= 30 { failures = 0 }
        let header = frame.header
        DispatchQueue.main.async { [output = self.output] in output(header, ready) }
      } catch {
        healthy = 0
        waiting = true
        failures += 1
        if let decoder { VTDecompressionSessionInvalidate(decoder) }
        decoder = nil
        let delay = 0.1 * pow(2.0, Double(failures - 1))
        let fused = failures >= 4
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
          [failed = self.failed, code = self.status] in
          failed(fused, code)
        }
      }
    }
  }
}
