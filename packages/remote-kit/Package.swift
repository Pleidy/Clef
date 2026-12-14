// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "ClefRemoteKit", platforms: [.macOS(.v14), .iOS("16.4")],
  products: [.library(name: "ClefRemoteKit", targets: ["ClefRemoteKit"])],
  targets: [
    .target(name: "ClefRemoteKit"),
    .testTarget(name: "ClefRemoteKitTests", dependencies: ["ClefRemoteKit"]),
  ])
