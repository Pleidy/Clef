#!/bin/bash
# Run after pnpm check:artifacts on Apple Silicon.
set -euo pipefail
cd "$(dirname "$0")/.."
signing_key="${CLEF_UPDATE_PRIVATE_KEY:?Set CLEF_UPDATE_PRIVATE_KEY to the PEM signing key}"
unset CLEF_UPDATE_PRIVATE_KEY
export CSC_IDENTITY_AUTO_DISCOVERY=false
build_dir="${CLEF_BUILD_DIR:-$PWD/apps/desktop/dist}"
pnpm --filter @clef/desktop run package --dir --arm64 --config.directories.output="$build_dir"
release="${CLEF_RELEASE_DIR:-/private/tmp/clef-release}"
mkdir -p "$release"
app="$release/Clef.app"
ditto "$build_dir/mac-arm64/Clef.app" "$app"
res="$app/Contents/Resources"
node="$res/node-runtime/bin/node"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
cmp scripts/update.pem "$res/clefd/update.pem"
for key in CFBundleShortVersionString CFBundleVersion ClefReleaseSeries; do
  /usr/bin/plutil -extract "$key" raw -o - "$app/Contents/Info.plist"
done
(
  cd "$res/clefd"
  "$node" --input-type=commonjs <<'JS'
const assert = require('node:assert/strict')
const fs = require('node:fs')
assert.equal(process.versions.node, '24.23.0')
const framework = fs.readFileSync('../../Frameworks/Electron Framework.framework/Electron Framework')
const marker = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX')
assert.ok(framework.includes(marker))
const offset = framework.indexOf(marker) + marker.length
assert.equal(framework[offset], 1, 'Fuse version')
const fuses = framework.toString('ascii', offset + 2, offset + 2 + framework[offset + 1])
assert.equal(fuses[0], '0', 'RunAsNode')
assert.equal(fuses[2], '0', 'EnableNodeOptionsEnvironmentVariable')
assert.equal(fuses[3], '0', 'EnableNodeCliInspectArguments')
assert.equal(fuses[4], '1', 'EnableEmbeddedAsarIntegrityValidation')
assert.equal(fuses[5], '1', 'OnlyLoadAppFromAsar')
new (require('node:crypto').X509Certificate)(fs.readFileSync('update.pem'))
for (const file of ['index.js', 'clef-host.js', 'worker.js', 'search.js', 'mcp.js', 'cli.js', 'install.mjs', 'launchd.plist']) fs.accessSync(file)
assert.equal(require('node:sqlite').DatabaseSync.name, 'DatabaseSync')
const archive = fs.readFileSync('../app.asar')
const header = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)))
for (const path of ['out/main/index.js', 'out/preload/index.cjs', 'out/renderer/index.html',
  'node_modules/@xterm/xterm/lib/xterm.mjs', 'node_modules/@xterm/addon-webgl/lib/addon-webgl.mjs']) {
  assert.ok(path.split('/').reduce((dir, name) => dir.files[name], header).size > 0, path)
}
const pty = require('node-pty').spawn('/bin/echo', ['ok'], {env:{}, cwd:process.cwd()})
let output = ''
pty.onData(text => { output += text })
pty.onExit(({exitCode}) => { assert.equal(exitCode,0); assert.equal(output.trim(),'ok'); console.log('Node, SQLite, PTY, update.pem, fuses OK', fuses) })
JS
  ./clef --help >/dev/null
)
printf '%s' "$signing_key" | node scripts/sign-update.ts "$app"
unset signing_key
cd "$release"
ditto -c -k --keepParent Clef.app Clef.zip
shasum -a 256 Clef.zip Clef.app.sig > SHA256SUMS
cat SHA256SUMS
