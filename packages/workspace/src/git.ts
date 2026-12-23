import { basename } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export function repositoryEnv(index?: string) {
  const env = { ...process.env }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key]
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1',
    ...(index && { GIT_INDEX_FILE: index }) }
}

export async function git(cwd: string, args: string[], index?: string, shadow?: string, input?: string) {
  const repo = shadow ? ['--git-dir=' + shadow, '--work-tree=' + cwd] : []
  const job = execute('git', ['--literal-pathspecs', ...repo, ...args], {
    cwd, maxBuffer: Infinity, env: repositoryEnv(index),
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
