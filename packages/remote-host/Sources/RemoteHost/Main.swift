import AppKit

@main enum Main {
  static func main() {
    signal(SIGPIPE, SIG_IGN)
    NSApplication.shared.setActivationPolicy(.accessory)
    let pipe = ControlPipe()
    let server = RemoteServer(pipe)
    pipe.start(server)
    NSApplication.shared.run()
  }
}
