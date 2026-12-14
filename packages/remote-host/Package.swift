// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "RemoteHost", platforms: [.macOS(.v14)],
  products: [.executable(name: "clef-remote-host", targets: ["RemoteHost"])],
  dependencies: [.package(path: "../remote-kit")],
  targets: [
    .executableTarget(
      name: "RemoteHost", dependencies: [.product(name: "ClefRemoteKit", package: "remote-kit")]),
    .testTarget(name: "RemoteHostTests", dependencies: ["RemoteHost"]),
  ])
