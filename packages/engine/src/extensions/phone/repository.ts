import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'

// Only inspect engine-resolved workspaces. No renderer-supplied paths,
// Git processes or repository configuration are needed to find the checkout.
export async function repository(project: string) {
  let folder = await realpath(project)
  while (folder !== dirname(folder)) {
    const marker = join(folder, '.git')
    const meta = await lstat(marker).catch(() => undefined)
    if (meta?.isDirectory()) return { root: folder, gitDir: marker }
    if (meta?.isFile() && meta.size < 8192) {
      const pointer = /^gitdir: (.+)$/m.exec(await readFile(marker, 'utf8'))?.[1]
      if (!pointer) return
      const gitDir = resolve(folder, pointer)
      const parent = dirname(gitDir)
      // A linked worktree points at <checkout>/.git/worktrees/<id>.
      const root = basename(parent) === 'worktrees' && basename(dirname(parent)) === '.git' ? dirname(dirname(parent)) : folder
      return { root, gitDir }
    }
    folder = dirname(folder)
  }
}

export async function checkoutBranch(path?: string) {
  if (!path || !isAbsolute(path)) return
  try {
    const repo = await repository(path)
    if (!repo) return
    // Linked worktrees share a repository but each has its own HEAD.
    const head = join(repo.gitDir, 'HEAD')
    const meta = await lstat(head)
    if (!meta.isFile() || meta.size > 4096) return
    return /^ref: refs\/heads\/([^\s\0]+)$/.exec((await readFile(head, 'utf8')).trimEnd())?.[1]
  } catch { return undefined }
}

// Only poll the visible session. Git replaces HEAD atomically, including while idle.
export function followBranch(path: () => string | undefined, send: (branch?: string) => void) {
  let previous: string | undefined
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  async function refresh() {
    const cwd = path()
    const branch = await checkoutBranch(cwd)
    if (stopped) return
    if (cwd === path() && branch !== previous) {
      previous = branch
      send(branch)
    }
    timer = setTimeout(refresh, 3000)
    timer.unref()
  }
  void refresh()
  return () => { stopped = true; clearTimeout(timer) }
}

export function repositoryLookup(refresh: () => void) {
  const cache = new Map<string, { expires: number; repoId?: string; repoName?: string; repositoryKnown?: boolean }>()
  return (path: string) => {
    let value = cache.get(path)
    if (!value || value.expires < Date.now()) {
      const next = { expires: Date.now() + 300000, repositoryKnown: false }
      cache.set(path, next)
      void repository(path).then(repo => {
        const root = repo?.root
        cache.set(path, { ...next, repositoryKnown: true, ...(root && {
          repoName: basename(root), repoId: createHash('sha256').update(root).digest('base64url'),
        }) })
        refresh()
      }).catch(() => {})
      value = next
    }
    const { repoId, repoName, repositoryKnown } = value
    return { repoId, repoName, repositoryKnown }
  }
}
