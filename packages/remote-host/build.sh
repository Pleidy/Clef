#!/bin/sh
set -eu
cd "$(dirname "$0")"
swift build -c release
mkdir -p dist
cp .build/release/clef-remote-host dist/
