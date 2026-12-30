#!/bin/bash
# Run after pnpm check:artifacts on Apple Silicon.
set -euo pipefail
cd "$(dirname "$0")/.."
# Local device testing needs a signed .app only. Keep update publishing fail-closed.
if [[ "${CLEF_APP_ONLY:-0}" != 1 ]]; then
  signing_key="${CLEF_UPDATE_PRIVATE_KEY:?Set CLEF_UPDATE_PRIVATE_KEY to the PEM signing key}"
fi
unset CLEF_UPDATE_PRIVATE_KEY
export CSC_IDENTITY_AUTO_DISCOVERY=false

node_version=$(node -v)
expected_node=$(node -p "require('./package.json').engines.node")
if [[ "${node_version#v}" != "$expected_node" ]]; then
  echo "Expected Node $expected_node, found ${node_version#v}" >&2
  exit 1
fi
for tool in pnpm swift; do
  command -v "$tool" >/dev/null || { echo "Missing required command: $tool" >&2; exit 1; }
done

# The suffix of an Apple Development common name is a user ID. Match the team
# against the certificate OU, and only use identities with a valid signing key.
clef_mac_identity() {
  node --input-type=commonjs <<'JS'
const { execFileSync } = require('node:child_process')
const { X509Certificate } = require('node:crypto')
const security = (...args) => execFileSync('/usr/bin/security', args, { encoding: 'utf8' })
const list = security('find-identity', '-v', '-p', 'codesigning')
const hashes = Array.from(list.matchAll(/\) ([A-Fa-f0-9]{40}) "Apple Development:/g), m => m[1].toUpperCase())
let selected = hashes[0] ?? '-'
const teamOu = process.env.CLEF_MAC_SIGN_OU?.trim()
if (hashes.length && teamOu) {
  const pem = security('find-certificate', '-a', '-p', '-c', 'Apple Development:')
  for (const block of pem.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/g) ?? []) {
    const cert = new X509Certificate(block)
    const hash = cert.fingerprint.replaceAll(':', '')
    if (hashes.includes(hash) && cert.subject.split('\n').includes('OU=' + teamOu)) {
      selected = hash
      break
    }
  }
}
console.log(selected)
JS
}
identity="${CLEF_MAC_SIGN_IDENTITY:-}"
if [[ -z "$identity" ]]; then
  identity=$(clef_mac_identity)
  if [[ "$identity" == - && "${CLEF_ALLOW_ADHOC:-0}" != 1 ]]; then
    echo "No Apple Development identity found. Ad-hoc signing invalidates macOS Screen Recording, Accessibility, Speech Recognition and Keychain permissions after rebuilds. Set CLEF_ALLOW_ADHOC=1 or CLEF_MAC_SIGN_IDENTITY=- to proceed." >&2
    exit 1
  fi
fi
if [[ "$identity" == - ]]; then
  echo "Warning: using ad-hoc signing. macOS permissions may be lost after rebuilding." >&2
fi
echo "Mac signing identity: $identity"
build_dir="${CLEF_BUILD_DIR:-$PWD/apps/desktop/dist}"
release="${CLEF_RELEASE_DIR:-/private/tmp/clef-release}"
mkdir -p "$build_dir" "$release"
exec 9<"$build_dir" 8<"$release"
/usr/bin/lockf -st 0 9 || { echo "Packaging busy: $build_dir" >&2; exit 1; }
if [[ ! "$build_dir" -ef "$release" ]]; then
  /usr/bin/lockf -st 0 8 || { echo "Packaging busy: $release" >&2; exit 1; }
fi
# Keep the locks in this shell only, even if a build tool outlives it.
{
packages/remote-host/build.sh
pnpm --filter @clef/desktop run package --dir --arm64 --config.directories.output="$build_dir"
app="$release/Clef.app"
rm -f "$app.sig"
rm -rf "$app"
mv "$build_dir/mac-arm64/Clef.app" "$app"
res="$app/Contents/Resources"
node="$res/node-runtime/bin/node"
helper="$res/remote/clef-remote-host"
[[ -f "$helper" && -x "$helper" ]] || { echo "Missing executable remote helper" >&2; exit 1; }
lipo "$helper" -verify_arch arm64
codesign --force --identifier com.clef.remote-host --sign "$identity" "$helper"
codesign --force --sign "$identity" "$app/Contents/Resources/metrics.node"
codesign --force --deep --sign "$identity" "$app"
codesign --verify --strict -R='identifier "com.clef.remote-host"' "$helper"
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
const headerBytes = archive.subarray(16, 16 + archive.readUInt32LE(12))
const integrity = JSON.parse(require('node:child_process').execFileSync('/usr/bin/plutil',
  ['-extract', 'ElectronAsarIntegrity', 'json', '-o', '-', '../../Info.plist'], { encoding: 'utf8' }))
assert.deepEqual(integrity['Resources/app.asar'], {
  algorithm: 'SHA256', hash: require('node:crypto').createHash('sha256').update(headerBytes).digest('hex')
})
const header = JSON.parse(headerBytes)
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
if [[ "${CLEF_APP_ONLY:-0}" == 1 ]]; then
  echo "Verified $app (app only)"
  exit 0
fi
printf '%s' "$signing_key" | node scripts/sign-update.ts "$app"
unset signing_key
cd "$release"
ditto -c -k --keepParent Clef.app Clef.zip
shasum -a 256 Clef.zip Clef.app.sig > SHA256SUMS
cat SHA256SUMS
} 9<&- 8<&-
