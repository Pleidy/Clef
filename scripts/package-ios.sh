#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../apps/mobile/ios"
: "${DEVELOPMENT_TEAM:?Set DEVELOPMENT_TEAM}"
mkdir -p build
exec 9<build
/usr/bin/lockf -st 0 9 || { echo "Packaging busy: $PWD/build" >&2; exit 1; }
trap 'rm -rf build/Payload' EXIT
{

xcodebuild -workspace Clef.xcworkspace -scheme Clef -configuration Release \
  -destination generic/platform=iOS -derivedDataPath "$PWD/build/DerivedData" \
  -jobs 6 -hideShellScriptEnvironment DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" CODE_SIGN_STYLE=Automatic build

app=build/DerivedData/Build/Products/Release-iphoneos/Clef.app
test "$(plutil -extract CFBundleVersion raw "$app/Info.plist")" = "$(node -p "require('../../../package.json').buildNumber")"
test "$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")" = com.clef.app
test -s "$app/main.jsbundle"
codesign --verify --deep --strict "$app"
rm -rf build/Payload
mkdir build/Payload
ditto "$app" build/Payload/Clef.app
rm -f build/Clef.ipa
ditto -c -k --norsrc --keepParent build/Payload build/Clef.ipa
unzip -tq build/Clef.ipa
} 9<&-
