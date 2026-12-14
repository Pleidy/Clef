import Foundation
import IOKit.ps
import IOKit.pwr_mgt

final class RemoteStayAwake {
  private var sleep: IOPMAssertionID = 0, activity: IOPMAssertionID = 0
  private var source: CFRunLoopSource?
  func update(_ enabled: Bool) {
    if !enabled {
      if let source {
        CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
        CFRunLoopSourceInvalidate(source)
        self.source = nil
      }
      releaseSleep()
      return
    }
    guard source == nil else { return }
    let context = Unmanaged.passUnretained(self).toOpaque()
    guard
      let listener = IOPSNotificationCreateRunLoopSource(
        { context in
          guard let context else { return }
          Unmanaged<RemoteStayAwake>.fromOpaque(context).takeUnretainedValue().refresh()
        }, context)?.takeRetainedValue()
    else { return }
    source = listener
    CFRunLoopAddSource(CFRunLoopGetMain(), listener, .commonModes)
    refresh()
  }
  private func refresh() {
    let info = IOPSCopyPowerSourcesInfo().takeRetainedValue()
    let onAC =
      IOPSGetProvidingPowerSourceType(info).takeUnretainedValue() as String == kIOPSACPowerValue
    if onAC {
      if sleep == 0 {
        IOPMAssertionCreateWithName(
          kIOPMAssertionTypePreventUserIdleSystemSleep as CFString,
          IOPMAssertionLevel(kIOPMAssertionLevelOn), "Clef remote control" as CFString, &sleep)
      }
    } else {
      releaseSleep()
    }
  }
  private func releaseSleep() {
    if sleep != 0 {
      IOPMAssertionRelease(sleep)
      sleep = 0
    }
  }
  func wake() {
    if activity != 0 {
      IOPMAssertionRelease(activity)
      activity = 0
    }
    IOPMAssertionDeclareUserActivity(
      "Clef remote session" as CFString, kIOPMUserActiveLocal, &activity)
  }
  func stop() {
    update(false)
    if activity != 0 {
      IOPMAssertionRelease(activity)
      activity = 0
    }
  }
  deinit { stop() }
}
