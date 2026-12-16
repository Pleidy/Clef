import { expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from '@clef/contracts'
import { verifyInstall } from '../src/sign.ts'

const candidate = vi.hoisted(() => ({ team: 'TEAM123', signature: 'valid', build: '2', protocol: 21 }))
vi.mock('node:fs/promises', () => ({
  readFile: async () => JSON.stringify({ protocolVersion: candidate.protocol }),
}))
vi.mock('node:child_process', () => ({
  execFile: (_file: string, args: string[], callback: (error: null, output: object) => void) => {
    const current = args.at(-1)!.startsWith('Current.app')
    const fields: Record<string, string> = {
      CFBundleIdentifier: 'com.clef.app', CFBundleShortVersionString: '1.0.0',
      ClefReleaseSeries: 'r2', CFBundleVersion: current ? '1' : candidate.build,
    }
    const signature = current ? 'valid' : candidate.signature
    const team = current ? 'TEAM123' : candidate.team
    callback(null, { stdout: fields[args[1]], stderr: 'CDHash=abc123\nSignature=' + signature + '\nTeamIdentifier=' + team })
  },
}))

it('localVerified requires a matching non-ad-hoc team, newer build and matching protocol', async () => {
  const verify = () => verifyInstall('Current.app', 'Staged.app', 'localVerified')
  candidate.protocol = PROTOCOL_VERSION
  await expect(verify()).resolves.toMatchObject({ cdHash: 'abc123', teamId: 'TEAM123', buildNumber: 2 })
  candidate.team = 'OTHER'
  await expect(verify()).rejects.toThrow('签名团队')
  candidate.team = 'TEAM123'
  candidate.signature = 'adhoc'
  await expect(verify()).rejects.toThrow('签名团队')
  candidate.signature = 'valid'
  candidate.build = '1'
  await expect(verify()).rejects.toThrow('构建号')
  candidate.build = '2'
  candidate.protocol++
  await expect(verify()).rejects.toThrow('安装器')
})
