#!/bin/bash
set -eu
cd "$(dirname "$0")/../../../.."
lib=packages/remote-kit/.build/debug
(cd packages/remote-kit && swift build)
swiftc -I "$lib/Modules" "$lib"/ClefRemoteKit.build/*.swift.o apps/mobile/modules/clef-remote/ios/{ClefRemoteDecoder,PhoneVideo}.swift packages/remote-host/Tests/Loopback/main.swift -o "$lib/remote-loopback"
"$lib/remote-loopback" packages/remote-host/dist/clef-remote-host "${1:-127.0.0.1}" "${2:-tcp}" "${3:-hevc}"
