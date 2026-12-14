import AVFoundation
import ClefRemoteKit
import ExpoModulesCore
import UIKit

final class ClefRemoteView: ExpoView, VideoSurface {
  override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }
  let keyboard = ClefRemoteKeyboard()
  private let session = ClefRemoteSession.shared
  private var engine = PadEngine(mode: .touch)
  private let canvas = CALayer(), pointer = CALayer()
  private var picture = AVSampleBufferDisplayLayer()
  private var backdrop: AVSampleBufferDisplayLayer?
  private var display = CGSize.zero, region = ScreenCrop.full, position = CGPoint.zero
  private var viewport = ScreenCrop.full {
    didSet { engine.zoomed = !trackpad && viewport.width < 0.999 }
  }
  private var currentShape = ""
  private var cropID: UInt32 = 0
  private var requested = ScreenCrop.full
  private var settle: DispatchWorkItem?
  var trackpad = false {
    didSet {
      if trackpad != oldValue {
        if !contacts.isEmpty { reset() }
        settle?.cancel()
        engine.mode = trackpad ? .trackpad : .touch
        viewport = ScreenCrop.full
        layoutPicture()
        publishCrop(viewport)
      }
    }
  }
  private var contacts = Set<UITouch>()
  private var hold: Timer?
  required init(appContext: AppContext?) {
    super.init(appContext: appContext)
    isMultipleTouchEnabled = true
    canvas.masksToBounds = true
    pointer.isHidden = true
    layer.addSublayer(canvas)
    picture.videoGravity = .resize
    canvas.addSublayer(picture)
    pointer.contentsScale = UIScreen.main.scale
    pointer.contentsGravity = .resizeAspect
    pointer.bounds = CGRect(x: 0, y: 0, width: 22, height: 24)
    pointer.shadowOpacity = 0.8
    pointer.shadowRadius = 2
    pointer.shadowOffset = CGSize(width: 0, height: 1)
    canvas.addSublayer(pointer)
    clear()
    keyboard.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
    addSubview(keyboard)
    NotificationCenter.default.addObserver(
      self, selector: #selector(reset), name: UIApplication.didEnterBackgroundNotification,
      object: nil)
  }
  deinit {
    retry?.cancel()
    hold?.invalidate()
    settle?.cancel()
    NotificationCenter.default.removeObserver(self)
  }
  @objc func reset() {
    hold?.invalidate()
    contacts.removeAll()
    session.actions(engine.cancel())
    session.send(.releaseAll)
  }
  override func willMove(toWindow window: UIWindow?) {
    if window == nil {
      reset()
      settle?.cancel()
      if session.video.view === self { session.video.view = nil }
      clear()
    }
    super.willMove(toWindow: window)
  }
  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { session.video.attach(self) }
  }
  override func layoutSubviews() {
    super.layoutSubviews()
    geometry(display)
    if pending != nil { flushPending() }
  }
  func geometry(_ size: CGSize) {
    display = size
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    canvas.frame =
      size.width > 0 && size.height > 0 ? AVMakeRect(aspectRatio: size, insideRect: bounds) : bounds
    CATransaction.commit()
    layoutPicture()
  }
  func mapPoint(_ x: Float, _ y: Float) -> CGPoint {
    CGPoint(
      x: viewport.minX + CGFloat(x) * viewport.width,
      y: viewport.minY + CGFloat(y) * viewport.height)
  }
  private func layoutPicture() {
    let w = canvas.bounds.width / viewport.width
    let h = canvas.bounds.height / viewport.height
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    backdrop?.frame = CGRect(x: -viewport.minX * w, y: -viewport.minY * h, width: w, height: h)
    picture.frame = CGRect(
      x: (region.minX - viewport.minX) * w, y: (region.minY - viewport.minY) * h,
      width: region.width * w, height: region.height * h)
    pointer.position = CGPoint(
      x: (position.x - viewport.minX) * w, y: (position.y - viewport.minY) * h)
    CATransaction.commit()
  }
  private var pending: (CMSampleBuffer, CGRect)?
  private var retry: DispatchWorkItem?
  private var attempts = 0
  private var rendered = false
  private func removeBackdrop() {
    backdrop?.flushAndRemoveImage()
    backdrop?.removeFromSuperlayer()
    backdrop = nil
  }
  func clear() {
    requested = ScreenCrop.full
    removeBackdrop()
    retry?.cancel()
    retry = nil
    pending = nil
    attempts = 0
    rendered = false
    picture.flushAndRemoveImage()
    pointer.isHidden = true
    viewport = ScreenCrop.full
    region = viewport
    settle?.cancel()
  }
  func present(_ sample: CMSampleBuffer, rect: CGRect) {
    pending = (sample, rect)
    flushPending()
  }
  // Keep one decoded image through initial layout and layer backpressure, including static desktops.
  private func flushPending() {
    guard window != nil, session.video.view === self else { return }
    if picture.status == .failed || attempts >= 90 {
      let code = (picture.error as NSError?)?.code ?? 0
      picture.flushAndRemoveImage()
      attempts = 0
      rendered = false
      session.video.layerFailed(code)
      if pending == nil { return }
    }
    if let (sample, rect) = pending, !canvas.bounds.isEmpty, picture.isReadyForMoreMediaData {
      // Keep the last full frame behind a reduced-resolution crop during local pans.
      if rect != ScreenCrop.full && region == ScreenCrop.full && backdrop == nil {
        backdrop = picture
        picture = AVSampleBufferDisplayLayer()
        picture.videoGravity = .resize
        canvas.insertSublayer(picture, below: pointer)
      }
      region = rect
      layoutPicture()
      picture.enqueue(sample)
      if rect == ScreenCrop.full && backdrop != nil { removeBackdrop() }
      session.video.enqueued()
      pending = nil
      pointer.isHidden = false
    }
    if #available(iOS 17.4, *) {
      rendered = picture.isReadyForDisplay
    } else {
      rendered = picture.status == .rendering
    }
    if rendered && pending == nil {
      attempts = 0
      session.video.displayed()
      return
    }
    guard retry == nil else { return }
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.retry = nil
      self.attempts += 1
      self.flushPending()
    }
    retry = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.016, execute: work)
  }
  func cursor(_ point: CGPoint, shape: String) {
    position = point
    if currentShape != shape {
      currentShape = shape
      let names = [
        "text": "text.cursor", "hand": "hand.point.up.fill", "openHand": "hand.raised.fill",
        "closedHand": "hand.raised.fill", "crosshair": "plus", "resizeX": "arrow.left.and.right",
        "resizeY": "arrow.up.and.down",
      ]
      let image = UIImage(systemName: names[shape] ?? "cursorarrow")?.withTintColor(
        .white, renderingMode: .alwaysOriginal)
      pointer.contents = image?.cgImage
      pointer.anchorPoint = shape == "arrow" ? .zero : CGPoint(x: 0.5, y: 0.5)
    }
    layoutPicture()
  }
  private func publishCrop(_ rect: CGRect) {
    guard session.video.canCrop, requested != rect else { return }
    requested = rect
    cropID &+= 1
    session.send(.screenCrop(rect: rect, cropId: cropID))
  }
  func zoom(_ scale: CGFloat, from: CGPoint, to: CGPoint) {
    let w = canvas.bounds.width
    let h = canvas.bounds.height
    guard w > 0, h > 0 else { return }
    let size = min(1, max(0.125, viewport.width / scale))
    func rect(_ x: CGFloat, _ y: CGFloat, _ s: CGFloat) -> CGRect {
      CGRect(x: max(0, min(1 - s, x)), y: max(0, min(1 - s, y)), width: s, height: s)
    }
    let old = viewport
    viewport = rect(
      old.minX + (from.x * old.width - to.x * size) / w,
      old.minY + (from.y * old.height - to.y * size) / h, size)
    layoutPicture()
    settle?.cancel()
    settle = nil
    guard session.video.canCrop else { return }
    if size >= 0.75 { return publishCrop(ScreenCrop.full) }
    guard size < 0.65 else { return }
    let margin = min((1 - size) / 2, size * 0.25)
    let target = rect(viewport.minX - margin, viewport.minY - margin, size + 2 * margin)
    let task = DispatchWorkItem { [weak self] in self?.publishCrop(target) }
    settle = task
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.22, execute: task)
  }
  private func update(_ t: Double) {
    let sorted = contacts.sorted {
      UInt(bitPattern: ObjectIdentifier($0)) < UInt(bitPattern: ObjectIdentifier($1))
    }
    let area = trackpad ? bounds : canvas.frame
    guard !area.isEmpty else { return }
    let points = sorted.map { touch in
      let p = touch.location(in: self)
      return CGPoint(
        x: min(area.width, max(0, p.x - area.minX)), y: min(area.height, max(0, p.y - area.minY)))
    }
    session.actions(engine.update(points, size: area.size, now: t))
  }
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    if !trackpad && pointer.isHidden { return }
    if !trackpad && contacts.isEmpty
      && touches.allSatisfy({ !canvas.frame.contains($0.location(in: self)) })
    {
      return
    }
    session.video.activity()
    contacts.formUnion(touches)
    update(ProcessInfo.processInfo.systemUptime)
    hold?.invalidate()
    hold = Timer.scheduledTimer(withTimeInterval: 0.56, repeats: false) { [weak self] _ in
      guard let self else { return }
      self.session.actions(self.engine.tick(ProcessInfo.processInfo.systemUptime))
    }
  }
  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    update(ProcessInfo.processInfo.systemUptime)
  }
  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    contacts.subtract(touches)
    update(ProcessInfo.processInfo.systemUptime)
    if contacts.isEmpty { hold?.invalidate() }
  }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { reset() }
}
