import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempDisposableSync, realpathSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claude, codex, startProvider } from '@clef/providers'
import { expect, it } from 'vitest'
import { providerKeys } from '../../engine/src/lifecycle/keys.ts'
import { keychainServices, macKeychain, MissingKey } from '../src/index.ts'

it.runIf(process.platform === 'darwin')('persists only references and hands keys to the requested child at launch', async () => {
  using dir = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'next-key-'))
  const path = join(dir.path, 'test.keychain-db')
  // security create-keychain normally also writes the user search list.
  const profile = '(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ' +
    JSON.stringify(dir.path) + ') (literal "/dev/null"))'
  const isolated = (command: string) => execFileSync('/usr/bin/sandbox-exec',
    ['-p', profile, '/usr/bin/security', '-i'], { input: command + '\n', stdio: 'pipe' })
  const search = () => execFileSync('/usr/bin/security', ['list-keychains'])
  const before = search()
  const target = JSON.stringify(path)
  isolated('create-keychain -p ' + randomUUID() + ' ' + target)
  try {
    expect(search().equals(before)).toBe(true)
    const chain = macKeychain(path)
    const keys = providerKeys(dir.path, chain)
    expect(keys.reference('codex')).toBeUndefined()
    const refs = {
      codex: { service: keychainServices.provider, account: randomUUID() },
      claude: { service: keychainServices.provider, account: randomUUID() },
    }
    const settings = join(dir.path, 'settings.json')
    writeFileSync(settings, JSON.stringify({ providerKeys: refs }))
    for (const driver of [codex, claude]) {
      const ref = refs[driver.id]
      const spec = driver.buildLaunch({ cwd: dir.path, home: dir.path, stateDir: dir.path,
        apiKeyRef: keys.reference(driver.id) })
      await expect(keys.resolveSecret(spec.secret!.ref)).rejects.toThrow(MissingKey)
      const secret = randomUUID()
      await chain.set(ref, randomUUID())
      await chain.set(ref, secret)
      const env = spec.secret!.envKey
      const original = process.env[env]
      let started = false
      await startProvider(spec, {
        resolveSecret: providerKeys(dir.path, macKeychain(path)).resolveSecret,
        async start(command) {
          started = true
          expect(command.env[env] === secret).toBe(true)
          expect(JSON.stringify([command.args, spec]).includes(secret)).toBe(false)
          return { async writeStdin() {}, stdout: (async function* () { yield '' })() }
        },
      })
      expect(started && process.env[env] === original).toBe(true)
      expect(readFileSync(settings, 'utf8').includes(secret)).toBe(false)
    }
    for (const service of [keychainServices.device, keychainServices.relay]) {
      const ref = { service, account: 'with spaces\n" ' + randomUUID() }
      const secret = randomUUID() + '\n中继 " \\ \n'
      await chain.set(ref, secret)
      expect(await macKeychain(path).get(ref) === secret).toBe(true)
    }
    expect(search().equals(before)).toBe(true)
  } finally {
    isolated('delete-keychain ' + target)
    expect(search().equals(before)).toBe(true)
  }
})
