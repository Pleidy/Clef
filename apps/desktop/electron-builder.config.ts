import { clefdPlist } from './src/main/launchd.ts'
import { writeFileSync } from 'node:fs'
import type { Configuration } from 'electron-builder'
import root from '../../package.json' with { type: 'json' }
import { bundleId, cliName, productName, scheme } from './src/resources.ts'

const engineFiles = ['launchd.plist', '*.js', 'package.json', cliName]

export default {
  appId: bundleId,
  productName,
  extraMetadata: { version: root.version },
  // Vite bundles the main process and renderer except the two xterm browser modules.
  files: ['out/**', '!out/native/**', '!node_modules/!(@xterm)/**/!(LICENSE*)', '!**/*.map', '!**/{src,test,tests,fixtures,preview}/**'],
  beforePack: async () => {
    if (process.versions.node !== root.engines.node) throw new Error(`${productName} 需要 Node ${root.engines.node}`)
    writeFileSync('../../packages/engine/dist/launchd.plist', clefdPlist('@RESOURCES@', '@DATA@'))
  },
  extraResources: [
    { from: 'out/native/metrics.node', to: 'metrics.node' },
    { from: '../../packages/remote-host/dist/clef-remote-host', to: 'remote/clef-remote-host' },
    { from: 'assets', to: '.', filter: ['tray.png', 'tray@2x.png'] },
    { from: process.execPath, to: 'node-runtime/bin/node' },
    { from: '../../packages/engine/dist', to: 'clefd', filter: engineFiles },
    // electron-builder skips a top-level node_modules when copying resources.
    { from: '../../packages/engine/dist/node_modules/node-pty', to: 'clefd/node_modules/node-pty' },
    { from: '../../scripts/update.pem', to: 'clefd/update.pem' },
    { from: '../../scripts/install.mjs', to: 'clefd/install.mjs' }
  ],
  protocols: [{ name: productName, schemes: [scheme] }],
  buildVersion: String(root.buildNumber),
  mac: {
    extendInfo: { ClefReleaseSeries: root.series,
      NSLocalNetworkUsageDescription: '允许已配对的手机通过局域网控制此 Mac。',
      NSBonjourServices: ['_clef-remote._tcp'],
      NSSpeechRecognitionUsageDescription: '在此 Mac 上离线识别从手机发起的听写。' },
    icon: 'assets/icon.icns',
    identity: process.env.CSC_NAME ?? '-',
    notarize: false
  },
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  }
} satisfies Configuration
