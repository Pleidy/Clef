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
  return { version, series, buildNumber, bytes: Buffer.from(JSON.stringify({ id, version, series, buildNumber, hash })) }
}

export async function verifyPackage(current: string, staged: string, signature: Buffer) {
  const cert = async (app: string) => new X509Certificate(
    await readFile(join(resources(app), 'clefd', 'update.pem')))
  const trusted = await cert(current)
  const { version, bytes, buildNumber } = await manifest(staged)
  if (current !== staged && buildNumber <= (await manifest(current)).buildNumber) throw Error('构建号未递增')
  if (!verify('sha256', bytes, trusted.publicKey, signature) ||
    !(await cert(staged)).raw.equals(trusted.raw)) throw new Error('更新签名不匹配')
  return version
}
