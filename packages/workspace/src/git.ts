import { lstat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export function repositoryEnv(index?: string) {
  const env = { ...process.env }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key]
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1',
    ...(index && { GIT_INDEX_FILE: index }) }
}

export async function git(cwd: string, args: string[], index?: string, shadow?: string, input?: string, alternates?: string[]) {
  const repo = shadow ? ['--git-dir=' + shadow, '--work-tree=' + cwd] : []
  const job = execute('git', ['--literal-pathspecs', ...repo, ...args], {
    cwd, maxBuffer: Infinity, env: { ...repositoryEnv(index),
      ...(alternates?.length && { GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates.join(':') }) },
  })
  job.child.stdin?.on('error', () => {}).end(input)
  return (await job).stdout
}

export const rev = async (cwd: string, ...args: string[]) => (await git(cwd, ['rev-parse', ...args])).trim()
export const branch = async (cwd: string) => (await git(cwd, ['symbolic-ref', '--short', 'HEAD'])).trim()

export async function existingCommit(cwd: string, ref: string, shadow?: string) {
  return (await git(cwd, ['rev-parse', '--verify', '--quiet', ref], undefined, shadow).catch(error => {
    if (error.code !== 1) throw error
    return ''
  })).trim()
}

export const pathsOf = (files: { path: string; from?: string }[]) =>
  [...new Set(files.flatMap(f => f.from ? [f.from, f.path] : [f.path]))]

export function keyFile(path: string) {
  const name = basename(path).toLowerCase()
  if (name === '.env' || name.startsWith('.env.')) return !/\.(example|sample|template|dist)$/.test(name)
  return /\.(pem|key|p8|p12|pfx|jks|keystore)$/.test(name) ||
    /^(id_rsa|id_dsa|id_ecdsa|id_ed25519|\.netrc|\.pypirc|credentials\.json|service-account.*\.json)$/.test(name)
}

const MAX_SHADOW_FILE_BYTES = 10 * 1024 * 1024

export async function stageShadow(cwd: string, paths: string[], run: (args: string[], input: string) => Promise<string>) {
  const add: string[] = [], missing: string[] = [], oversized: string[] = []
  for (let i = 0; i < paths.length; i += 128) {
    const batch = paths.slice(i, i + 128)
    const stats = await Promise.all(batch.map(path => lstat(join(cwd, path)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })))
    for (const [j, stat] of stats.entries()) {
      if (!stat) missing.push(batch[j])
      else if (stat.isFile() && stat.size > MAX_SHADOW_FILE_BYTES) oversized.push(batch[j])
      else if (stat.isFile() || stat.isSymbolicLink()) add.push(batch[j])
    }
  }
  const spec = ['--pathspec-from-file=-', '--pathspec-file-nul']
  if (missing.length) await run(['rm', '--cached', '--ignore-unmatch', ...spec], missing.join('\0') + '\0')
  if (add.length) await run(['add', '-f', ...spec], add.join('\0') + '\0')
  return oversized
}
