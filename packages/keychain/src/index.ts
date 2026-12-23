import { namespace } from '@clef/product'
import { execFile } from 'node:child_process'

export const keychainServices = {
  report: `${namespace}.report`,
  provider: `${namespace}.provider`,
  relay: `${namespace}.relay`,
  device: `${namespace}.device`,
} as const

export interface KeyRef {
  service: typeof keychainServices[keyof typeof keychainServices]
  account: string
}

export class MissingKey extends Error {
  constructor() { super('钥匙串中缺少密钥，请在设置中重新录入') }
}

// security -i parses one command per line. No credentials in argv, env or errors.
function security(args: string[], input?: string) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile('/usr/bin/security', args, { env: {}, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      if (error?.code === 44) reject(new MissingKey())
      else if (error) reject(new Error('无法访问系统钥匙串'))
      else resolve(stdout)
    })
    if (input) child.stdin!.end(input)
  })
}

export function macKeychain(file?: string): {
  set(ref: KeyRef, value: string): Promise<void>
  get(ref: KeyRef): Promise<string>
  delete?(ref: KeyRef): Promise<void>
} {
  const target = file ? [file] : []
  function identity({ service, account }: KeyRef) {
    if (!Object.values(keychainServices).includes(service)) throw new MissingKey()
    return ['-s', service, '-a', Buffer.from(account).toString('base64url')]
  }
  return {
    async set(ref: KeyRef, value: string) {
      const data = 'b64:' + Buffer.from(value).toString('base64')
      const line = ['add-generic-password', '-U', ...identity(ref), '-w', data,
        ...target.map(path => JSON.stringify(path))].join(' ') + '\n'
      // A split command could omit its explicit keychain argument.
      if (Buffer.byteLength(line) >= 4096) throw new Error('超出系统钥匙串工具的单行长度')
      await security(['-i'], line)
    },
    async delete(ref: KeyRef) {
      await security(['delete-generic-password', ...identity(ref), ...target])
    },
    async get(ref: KeyRef) {
      const reply = await security(['find-generic-password', ...identity(ref), '-w', ...target])
      if (!reply.startsWith('b64:')) throw new MissingKey()
      return Buffer.from(reply.slice(4), 'base64').toString()
    },
  }
}

// Inspect attributes only. Secrets travel on private pipes and never through argv.
export async function copyLegacyKeys(file?: string) {
  const target = file ? [file] : []
  const items = await security(['dump-keychain', ...target])
  for (const record of items.split(/^keychain:/m)) {
    if (!record.includes('class: "genp"')) continue
    const service = /"svce"<blob>="com\.clef\.next\.([\w.-]+)"/.exec(record)?.[1]
    const account = /"acct"<blob>="([\w-]+)"/.exec(record)?.[1]
    if (!service || !account) continue
    const id = ['-s', namespace + '.' + service, '-a', account]
    try {
      await security(['find-generic-password', ...id, ...target])
      continue
    } catch (error) {
      if (!(error instanceof MissingKey)) throw error
    }
    const value = await security(['find-generic-password', '-s', 'com.clef.next.' + service, '-a', account, '-w', ...target])
    const data = value.trimEnd()
    if (!/^b64:[A-Za-z0-9+/=]*$/.test(data)) throw new Error('无法读取旧版钥匙串条目')
    const line = ['add-generic-password', ...id, '-w', data, ...target.map(path => JSON.stringify(path))].join(' ') + '\n'
    if (Buffer.byteLength(line) >= 4096) throw new Error('超出系统钥匙串工具的单行长度')
    await security(['-i'], line)
    const saved = await security(['find-generic-password', ...id, '-w', ...target])
    if (saved !== value) throw new Error('钥匙串迁移校验失败')
  }
}
