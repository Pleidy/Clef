import { PROTOCOL_VERSION } from '@clef/contracts'
import { bundleId } from '@clef/product'
import { execFile } from 'node:child_process'
import { verify, X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const resources = (app: string) => join(app, 'Contents', 'Resources')

export async function manifest(app: string) {
  const plist = join(app, 'Contents', 'Info.plist')
  const field = async (name: string) => (await run('/usr/bin/plutil',
    ['-extract', name, 'raw', '-o', '-', plist])).stdout.trim()
  const id = await field('CFBundleIdentifier')
  if (id !== bundleId) throw new Error('更新包来源不匹配')
  const version = await field('CFBundleShortVersionString')
  const series = await field('ClefReleaseSeries')
  const buildNumber = Number(await field('CFBundleVersion'))
  if (series !== 'r2' || !Number.isSafeInteger(buildNumber) || buildNumber < 1) throw Error('无效的发布系列或构建号')
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  const { stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=4', app])
  const hash = /^CDHash=([0-9a-f]+)$/m.exec(stderr)?.[1]
  if (!hash) throw new Error('无法读取代码签名')
  const teamId = /^TeamIdentifier=([A-Za-z0-9]+)$/m.exec(stderr)?.[1]
  return { version, series, buildNumber, cdHash: hash, teamId, adhoc: /^Signature=adhoc$/m.test(stderr),
    bytes: Buffer.from(JSON.stringify({ id, version, series, buildNumber, hash })) }
}

async function verifyProtocol(staged: string) {
  const metadata = JSON.parse(await readFile(join(resources(staged), 'clefd', 'package.json'), 'utf8'))
  if (metadata.protocolVersion !== PROTOCOL_VERSION) throw Error('协议版本不一致，请使用安装器')
}

export async function verifyPackage(current: string, staged: string, signature: Buffer) {
  const cert = async (app: string) => new X509Certificate(
    await readFile(join(resources(app), 'clefd', 'update.pem')))
  const trusted = await cert(current)
  const info = await manifest(staged)
  if (current !== staged && info.buildNumber <= (await manifest(current)).buildNumber) throw Error('构建号未递增')
  if (!verify('sha256', info.bytes, trusted.publicKey, signature) ||
    !(await cert(staged)).raw.equals(trusted.raw)) throw new Error('更新签名不匹配')
  await verifyProtocol(staged)
  return info
}

export type InstallMode = 'signed' | 'localVerified'

export async function verifyInstall(current: string, staged: string, mode: InstallMode, source = staged) {
  let info
  if (mode === 'localVerified') {
    const installed = await manifest(current)
    info = await manifest(staged)
    if (info.adhoc || installed.adhoc || !info.teamId || info.teamId !== installed.teamId) throw Error('签名团队不匹配')
    if (info.buildNumber <= installed.buildNumber) throw Error('构建号未递增')
    await verifyProtocol(staged)
  } else {
    info = await verifyPackage(current, staged, await readFile(source + '.sig'))
  }
  const { buildNumber, cdHash, teamId, series, version } = info
  return { buildNumber, cdHash, teamId, series, version, mode }
}
