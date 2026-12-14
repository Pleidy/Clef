import { constants, lstat, open, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import ignore from 'ignore'
import type { FileQuery } from '@clef/contracts'
import type { State } from '@clef/orchestrator'

export function workspace(state: State, { sessionId, turnId }: { sessionId: string; turnId?: string }) {
  const session = state.sessions[sessionId]
  const turn = state.turns[turnId ?? state.attempts[session?.attemptId]?.currentTurnId]
  if (!turn || turn.sessionId !== sessionId) throw new Error('unknown-turn')
  return { root: turn.workspaceId, sessionId, turnId: turn.turnId }
}

type Rule = { directory: string; patterns: ignore.Ignore }
type Entry = { path: string; kind: 'directory' | 'file' }

async function rulesAt(directory: string, inherited: Rule[]) {
  const path = join(directory, '.gitignore')
  try {
    if ((await lstat(path)).isFile()) {
      return [...inherited, { directory, patterns: ignore().add(await readFile(path, 'utf8')) }]
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return inherited
}

function excluded(rules: Rule[], file: string, folder: boolean) {
  for (let i = rules.length - 1; i >= 0; i--) {
    const { directory, patterns } = rules[i]
    const result = patterns.test(relative(directory, file) + (folder ? '/' : ''))
    if (result.ignored || result.unignored) return result.ignored
  }
  return false
}

function within(root: string, file: string) {
  const path = relative(root, file)
  if (path === '..' || path.startsWith('../') || isAbsolute(path)) throw new Error('outside-project')
  return path
}

export async function projectPath(root: string, path = '.') {
  const requested = resolve(root, path)
  const canonical = await realpath(root)
  const key = within(root, requested)
  const file = await realpath(requested)
  const target = within(canonical, file)
  for (const name of new Set([key, target])) {
    let directory = canonical
    let rules: Rule[] = []
    if (!name) continue
    for (const part of name.split('/')) {
      rules = await rulesAt(directory, rules)
      directory = join(directory, part)
      if (part === '.git' || relative(canonical,directory) === '.clef/worktrees' || excluded(rules, directory, (await stat(directory)).isDirectory())) {
        throw new Error('ignored-path')
      }
    }
  }
  return file
}

async function* entries(root: string, directory: string, recursive: boolean, inherited: Rule[]): AsyncGenerator<Entry> {
  const rules = await rulesAt(directory, inherited)
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === '.git' || !(entry.isFile() || entry.isDirectory())) continue
    const file = join(directory, entry.name)
    if (relative(root,file) === '.clef/worktrees' || excluded(rules, file, entry.isDirectory())) continue
    if (recursive && entry.isDirectory()) yield* entries(root, file, true, rules)
    else yield { path: relative(root, file), kind: entry.isDirectory() ? 'directory' : 'file' }
  }
}

export const projectFiles = (root: string) => entries(root, root, true, [])

type Read = Extract<FileQuery['query'], { kind: 'files.read' | 'files.list' }>

export async function browse(root: string, query: Read) {
  const file = await projectPath(root, query.path)
  const { kind, offset = 0 } = query
  if (kind === 'files.read') {
    await using handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    const { size } = await handle.stat()
    const data = Buffer.alloc(Math.max(0, Math.min(query.maxBytes ?? 65536, size - offset)))
    const { bytesRead } = await handle.read(data, 0, data.length, offset)
    return { kind, path: query.path, offset, data: data.toString('base64', 0, bytesRead),
      nextOffset: offset + bytesRead < size ? offset + bytesRead : null }
  }
  const base = await realpath(root)
  let rules: Rule[] = []
  let directory = base
  if (base !== file) {
    for (const part of relative(base, file).split('/')) {
      rules = await rulesAt(directory, rules)
      directory = join(directory, part)
    }
  }
  const items: Entry[] = []
  for await (const entry of entries(base, file, false, rules)) items.push(entry)
  items.sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path))
  const end = offset + (query.limit ?? 100)
  return { kind, entries: items.slice(offset, end), more: end < items.length }
}
