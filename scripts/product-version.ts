import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import manifest from '../package.json' with { type: 'json' }

export function generateVersion(file: string) {
  writeFileSync(file, JSON.stringify({ version: manifest.version, series: manifest.series, buildNumber: manifest.buildNumber }, null, 2) + '\n')
}

export function checkVersion(file: string) {
  const { version, series, buildNumber } = JSON.parse(readFileSync(file, 'utf8'))
  if ((series && (series !== manifest.series || buildNumber !== manifest.buildNumber)) || version !== manifest.version) throw new Error(`${file} 产品版本应为 ${manifest.version}`)
}

// Expo does not regenerate an existing iOS project on every native build.
function nativeVersion(generate: boolean) {
  const plist = 'apps/mobile/ios/Clef/Info.plist'
  if (!existsSync(plist) || process.platform !== 'darwin') return
  for (const [key, value] of Object.entries({ CFBundleVersion: String(manifest.buildNumber), CFBundleShortVersionString: manifest.version })) {
    const actual = execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim()
    if (actual === value) continue
    if (!generate) throw Error(`iOS ${key} 为 ${actual}，应为 ${value}，请运行 pnpm version:generate`)
    execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist])
  }
}

if (import.meta.main) {
  const [action, file = 'packages/product/src/version.json'] = process.argv.slice(2)
  const mobile = 'apps/mobile/package.json'
  const app = 'apps/mobile/app.json'
  if (action === 'generate') {
    generateVersion(file)
    if (!process.argv[3]) {
      nativeVersion(true)
      for (const path of [mobile, app]) {
        const contents = readFileSync(path, 'utf8').replace(/"version": "[^"]+"/, '"version": "' + manifest.version + '"')
        writeFileSync(path, contents.replace(/"buildNumber": "\d+"/, '"buildNumber": "' + manifest.buildNumber + '"'))
      }
    }
  } else if (action === 'check') {
    checkVersion(file)
    if (!process.argv[3]) {
      nativeVersion(false)
      checkVersion(mobile)
      const { expo } = JSON.parse(readFileSync(app, 'utf8'))
      if (expo.version !== manifest.version || expo.ios.buildNumber !== String(manifest.buildNumber)) throw Error('Expo 产品版本不一致')
    }
  } else throw new Error('用法 product-version.ts <generate|check> [file.json]')

  if (!process.argv[3]) {
    const protocol = readFileSync('packages/contracts/src/version.ts', 'utf8').match(/PROTOCOL_VERSION = (\d+)/)![1]
    const phoneMin = readFileSync('packages/contracts/src/phone.ts', 'utf8').match(/PHONE_MIN_VERSION = (\d+)/)![1]
    for (const path of ['README.md', 'README.zh-CN.md', 'apps/mobile/README.md']) {
      const markers: [RegExp, string][] = [
        [/Build \d+/g, `Build ${manifest.buildNumber}`],
        [/Wire v\d+\b(?!–)/g, `Wire v${protocol}`],
        [/Wire v\d+–v\d+/g, `Wire v${phoneMin}–v${protocol}`],
      ]
      if (path !== 'apps/mobile/README.md') {
        markers.push(
          [/PROTOCOL_VERSION = \d+/g, `PROTOCOL_VERSION = ${protocol}`],
          [/com\.clef\.clefd\.v\d+/g, `com.clef.clefd.v${protocol}`],
        )
      }
      let contents = readFileSync(path, 'utf8')
      for (const [pattern, expected] of markers) {
        if (action === 'generate') contents = contents.replace(pattern, expected)
        else if (!contents.match(pattern)?.every(marker => marker === expected)) {
          throw Error(`${path} 版本标记应为 ${expected}，请运行 pnpm version:generate`)
        }
      }
      if (action === 'generate') writeFileSync(path, contents)
    }
  }
}
