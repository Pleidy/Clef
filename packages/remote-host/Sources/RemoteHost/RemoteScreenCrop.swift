import ClefRemoteKit
import VideoToolbox

final class RemoteScreenCrop {
  private var transfer: VTPixelTransferSession?
  private var pool: CVPixelBufferPool?
  init(width: Int, height: Int) throws {
    guard VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer) == noErr,
      let transfer
    else { throw RemoteError.invalid }
    let props: [CFString: Any] = [
      kCVPixelBufferWidthKey: width, kCVPixelBufferHeightKey: height,
      kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
      kCVPixelBufferIOSurfacePropertiesKey: [:] as NSDictionary,
      kCVPixelBufferMetalCompatibilityKey: true,
    ]
    guard CVPixelBufferPoolCreate(nil, nil, props as CFDictionary, &pool) == kCVReturnSuccess,
      VTSessionSetProperty(
        transfer, key: kVTPixelTransferPropertyKey_ScalingMode,
        value: kVTScalingMode_CropSourceToCleanAperture) == noErr
    else { throw RemoteError.invalid }
  }
  func apply(_ source: CVPixelBuffer, rect: CGRect) throws -> CVPixelBuffer {
    var pixel: CVPixelBuffer?
    guard let transfer, let pool,
      CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixel) == kCVReturnSuccess, let pixel
    else { throw RemoteError.invalid }
    let w = CGFloat(CVPixelBufferGetWidth(source))
    let h = CGFloat(CVPixelBufferGetHeight(source))
    let aperture: [CFString: Any] = [
      kCVImageBufferCleanApertureWidthKey: w * rect.width,
      kCVImageBufferCleanApertureHeightKey: h * rect.height,
      kCVImageBufferCleanApertureHorizontalOffsetKey: w * (rect.midX - 0.5),
      kCVImageBufferCleanApertureVerticalOffsetKey: h * (0.5 - rect.midY),
    ]
    let key = kCVImageBufferCleanApertureKey
    var mode = CVAttachmentMode.shouldNotPropagate
    let saved = CVBufferCopyAttachment(source, key, &mode)
    CVBufferSetAttachment(source, key, aperture as CFDictionary, .shouldNotPropagate)
    defer {
      if let saved {
        CVBufferSetAttachment(source, key, saved, mode)
      } else {
        CVBufferRemoveAttachment(source, key)
      }
    }
    guard VTPixelTransferSessionTransferImage(transfer, from: source, to: pixel) == noErr else {
      throw RemoteError.invalid
    }
    return pixel
  }
  deinit { if let transfer { VTPixelTransferSessionInvalidate(transfer) } }
}
