import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

if (process.platform === 'darwin') {
  const root = dirname(createRequire(import.meta.url).resolve('react-native-libsodium/package.json'))
  // pnpm skips dependency postinstall. CocoaPods does not run prepare_command for local pods.
  if (!existsSync(join(root, 'libsodium/build/libsodium-apple/Clibsodium.xcframework'))) {
    execFileSync('tar', ['-xzf', 'libsodium/build.tgz', '-C', 'libsodium'], { cwd: root })
  }
  // RN 0.88 removed RCTCxxBridge. Its bridgeless proxy still implements -runtime.
  const path = join(root, 'ios/Libsodium.mm')
  const source = readFileSync(path, 'utf8')
  if (source.includes('RCTCxxBridge')) {
    const patched = source.replace('#import <React/RCTBridge+Private.h>', `#import <React/RCTBridgeProxy.h>
@interface RCTBridgeProxy (LibsodiumRuntime)
- (void *)runtime;
@end`).replaceAll('RCTCxxBridge', 'RCTBridgeProxy')
    // Replace the local install's inode without writing through pnpm's hard link.
    writeFileSync(path + '.tmp', patched)
    renameSync(path + '.tmp', path)
  }
}
